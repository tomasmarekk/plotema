import { expect, type Locator, type Page } from "@playwright/test"
import messages from "../src/messages.json" with { type: "json" }
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { example } from "../src/example"
import { scriptPlaceKey } from "../src/scriptPlace"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page) {
  const project = makeProject("Off season", "Harbor")
  const scene = makeScene("Clifftop")
  scene.blocks = [makeBlock("action", "Surf."), makeBlock("action", "A lone skiff disappears.")]
  project.scenes.push(scene)
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await page.evaluate(({ id, scenes }) => sessionStorage.setItem("scene/" + id, scenes[1].id), saved)
  await button(page, saved.title).click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Clifftop")
  return saved
}

async function resume(page: Page, enabled: boolean) {
  await button(page, "Settings").click()
  const settings = page.getByRole("dialog", { name: "Settings" })
  const checkbox = settings.getByRole("checkbox", { name: "Resume at my last edit" })
  await expect(checkbox).toBeChecked({ checked: !enabled })
  await checkbox.press("Space")
  await expect(checkbox).toBeChecked({ checked: enabled })
  await button(settings, "Close").click()
  await expect(settings).toHaveCount(0)
}

const line = (page: Page, id: string) => page.locator(".manuscript #b-" + id)
const savedPlace = (page: Page, project: Project) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    scriptPlaceKey(project.id, users.editor.username),
  )
const selection = (node: Locator) =>
  node.evaluate((input: HTMLTextAreaElement) => [
    input.selectionStart,
    input.selectionEnd,
    input.selectionDirection,
  ])

async function expectSettledPosition(input: Locator) {
  // The target mounts first. Intersecting groups above it then replace
  // estimated heights with actual paragraph heights on subsequent frames.
  await input.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  await expect(input).toBeInViewport()
}

async function mark(page: Page, project: Project) {
  const scene = project.scenes[1]
  const id = scene.blocks[1].id
  const input = line(page, id)
  await input.focus()
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 12, "backward"))
  await expect
    .poll(() => savedPlace(page, project))
    .toEqual({
      sceneId: scene.id,
      blockId: id,
      start: 2,
      end: 12,
      direction: "backward",
    })
  return input
}

async function reopen(page: Page, project: Project) {
  await page.evaluate((id) => sessionStorage.removeItem("scene/" + id), project.id)
  await page.reload()
  await button(page, project.title).click()
}

test("opt-in restores a selection across reopen without history writes and clears it when disabled", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  const input = line(page, project.scenes[1].blocks[1].id)
  await input.focus()
  await input.blur()
  expect(await savedPlace(page, project)).toBeNull()
  await resume(page, true)
  await mark(page, project)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  await reopen(page, project)
  await expect(input).toBeFocused()
  expect(await selection(input)).toEqual([2, 12, "backward"])
  expect(await request(page, "get", { id: project.id })).toEqual(project)
  await input.press("Delete")
  await expect(input).toHaveValue("A  disappears.")
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(project.scenes[1].blocks[1].text)
  await resume(page, false)
  expect(await savedPlace(page, project)).toBeNull()
  await reopen(page, project)
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Harbor")
  await expect(page.locator(".manuscript textarea:focus")).toHaveCount(0)
})

test("a moved paragraph is restored in a windowed scene without opening a compact keyboard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  const input = await mark(page, project)
  const moved = project.scenes[1].blocks.pop()!
  project.scenes[0].blocks = [
    ...Array.from({ length: 164 }, (_, i) => makeBlock("action", "Wave " + i)),
    moved,
  ]
  await request(page, "save", { project })
  await page.setViewportSize({ width: 390, height: 844 })
  await reopen(page, project)
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Harbor")
  await expectSettledPosition(input)
  await expect.poll(() => selection(input)).toEqual([2, 12, "backward"])
  await expect(input).not.toBeFocused()
})

test("the resumed selection stays in view as a long continuous scene measures its paragraphs", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("preferences"))
      localStorage.setItem("preferences", JSON.stringify({ scriptView: "all", writing: "manual" }))
  })
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  const input = await mark(page, project)
  const scene = project.scenes[1]
  const paragraph = scene.blocks[1]
  scene.blocks = Array.from({ length: 188 }, (_, i) =>
    i === 156 ? paragraph : makeBlock("action", "Surf breaks over the seawall. " + i),
  )
  project.scenes.push(makeScene("Low tide"))
  await request(page, "save", { project })
  await reopen(page, project)
  await expect(page.locator(".flow-bar")).toBeVisible()
  await expect(input).toBeFocused()
  await expectSettledPosition(input)
  expect(await selection(input)).toEqual([2, 12, "backward"])
  await page.keyboard.type("ship")
  await expect(input).toHaveValue("A ship disappears.")
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(paragraph.text)
})

const expand = "Switch to paged script"
const compact = "Switch to full editor"
const writer = (page: Page) => page.getByRole("dialog", { name: "Edit scene", exact: true })
async function openFormat(page: Page) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  return page.getByRole("dialog", { name: expand })
}
async function toFull(page: Page) {
  await button(page, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
}

test("navigation carries selection and non-script stops through both formats", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const original = line(page, project.scenes[0].blocks[2].id)
  await original.focus()
  await original.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(3, 14, "backward"))
  for (const query of ["Eli Ward", "#5"]) {
    await page.keyboard.press("Control+g")
    const field = page.getByRole("textbox", { name: "Go to" })
    await field.fill(query)
    await field.press("Enter")
    if (query === "Eli Ward") await expect(page.locator(".cast-roster")).toBeVisible()
  }
  await expect(page.locator(".scene-title")).toHaveText("The Reef")
  await button(await openFormat(page), expand).click()
  const reader = page.locator(".script-browser")
  const first = reader.locator('.pg-scroll[aria-label="The Night Watch"]')
  await expect(reader.locator('.pg-scroll[aria-label="The Reef"]')).toBeVisible()
  await button(reader, "Back").click()
  await expect(first.locator('[data-current-line="true"]')).toBeVisible()
  await first.press("Control+]")
  await expect(reader.locator('.pg-scroll[aria-label="The Reef"]')).toBeVisible()
  await button(reader, "Back").click()
  await expect(first).toBeVisible()
  await toFull(page)
  await expect(original).toBeFocused()
  await expect.poll(() => selection(original)).toEqual([3, 14, "backward"])
  await button(page, "Go forward").click()
  await expect(page.locator(".cast-roster")).toBeVisible()
  await page.keyboard.press("Control+]")
  await expect(page.locator(".scene-title")).toHaveText("The Reef")
  await expect(button(page, "Go forward")).toBeDisabled()
})

test("navigation keeps a result queue and its paragraph through repeated switches", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await open(page)
  await button(await openFormat(page), expand).click()
  const reader = page.locator(".script-browser")
  const scene = reader.locator('.pg-scroll[aria-label="Clifftop"]')
  await expect(scene).toBeVisible()
  await button(reader, "Previous scene").click()
  await expect(reader.locator('.pg-scroll[aria-label="Harbor"]')).toBeVisible()
  await reader.getByRole("tab", { name: "Script text" }).click()
  const search = reader.getByRole("searchbox")
  await search.fill("skiff")
  await expect(scene.locator('[data-current-line="true"]')).toContainText("skiff")
  await toFull(page)
  const input = line(page, project.scenes[1].blocks[1].id)
  await expect(input).toBeFocused()
  await button(await openFormat(page), expand).click()
  await expect(search).toHaveValue("skiff")
  await expect(scene.locator('[data-current-line="true"]')).toContainText("skiff")
  await search.press("Control+[")
  await expect(reader.locator('.pg-scroll[aria-label="Harbor"]')).toBeVisible()
  await button(reader, "Go forward").click()
  await expect(search).toHaveValue("skiff")
  await expect(scene.locator('[data-current-line="true"]')).toContainText("skiff")
  await button(reader, "Back").click()
  await expect(reader.locator('.pg-scroll[aria-label="Harbor"]')).toBeVisible()
  await button(reader, "Next scene").click()
  await expect(scene).toBeVisible()
  await expect(button(reader, "Go forward")).toBeDisabled()
})

test("returning to an edited search hit cannot open a different paragraph", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await open(page)
  await button(await openFormat(page), expand).click()
  const reader = page.locator(".script-browser")
  await reader.getByRole("tab", { name: "Script text" }).click()
  await reader.getByRole("searchbox").fill("s")
  await expect(reader.locator('[data-current-line="true"]')).toContainText("Surf.")
  await toFull(page)
  const input = line(page, project.scenes[1].blocks[0].id)
  await expect(input).toBeFocused()
  await input.fill("Quiet.")
  const dialog = await openFormat(page)
  await button(dialog, expand).click()
  await expect(reader.locator('[data-current-line="true"]')).toContainText("Quiet.")
  await expect(reader.getByRole("searchbox")).toHaveValue("")
})

test("the selected discussion follows moved lines and preserves a reply and search across formats", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const draft = makeProject("Off season", "Harbor")
  const before = makeScene("Clifftop")
  const after = makeScene("Boathouse")
  const block = makeBlock("action", "A lone skiff disappears.")
  before.blocks = [block]
  draft.scenes.push(before, after)
  const project = await request(page, "save", { project: draft })
  for (const [kind, targetId, body] of [
    ["block", block.id, "Who sees the skiff?"],
    ["scene", before.id, "Keep the lighthouse in frame."],
  ]) {
    await request(page, "reviewCreate", {
      id: project.id, body, requestId: crypto.randomUUID(), priority: "normal",
      assignee: kind === "block" ? "@alex" : "",
      anchor: { revision: project.revision, sceneId: before.id, targetId, kind },
    })
  }
  project.scenes.splice(1, 1)
  project.scenes[1].blocks = [block]
  await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const notes = page.locator(".review-panel")
  await button(page, "Comments").click()
  const query = notes.getByLabel("Search comments or authors")
  await query.fill("skiff")
  await button(notes, "Filter").click()
  await page.getByRole("menuitem", { name: "Assigned to me" }).click()
  await notes.locator(".note-card").click()
  await expect(notes.locator(".note-message")).toContainText("Who sees the skiff?")
  await button(await openFormat(page), expand).click()
  const desk = page.locator(".pg-review")
  await expect(desk.locator(".reviewer-tools")).toContainText("Boathouse")
  await expect(desk.locator(".note-message")).toContainText("Who sees the skiff?")
  await expect(desk.locator(".note-excerpt")).toContainText("A lone skiff disappears.")
  const reply = notes.getByRole("textbox", { name: "Reply", exact: true })
  await reply.fill("The harbor master.")
  await reply.press("Control+Enter")
  await expect(desk.locator(".note-message")).toHaveCount(2)
  await button(desk, "Read script").click()
  const reader = page.locator(".script-browser")
  const search = reader.getByRole("searchbox", { name: "Search comments or authors" })
  await expect(search).toHaveValue("skiff")
  await expect(reader.locator(".pg-thread-scope")).toContainText("Assigned to me")
  const rows = reader.locator(".pg-threads").getByRole("option")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("2 · Boathouse")
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/thread-return.png", animations: "disabled" })
  }
  await toFull(page)
  await expect(notes.locator(".note-message")).toHaveCount(2)
  await expect(notes.locator(".note-message").last()).toContainText("The harbor master.")
  await button(notes, "Back").click()
  await expect(query).toHaveValue("skiff")
  await expect(notes.locator(".note-summary")).toContainText("Assigned to me")
  await line(page, block.id).fill("Two fishing boats appear.")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await button(await openFormat(page), expand).click()
  await expect(search).toHaveValue("skiff")
  await search.clear()
  await button(reader, "Filter").click()
  await page.getByRole("menuitem", { name: "Edited", exact: true }).click()
  await expect(reader.locator(".pg-thread-scope")).toContainText("Edited")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Who sees the skiff?")
  await button(reader, "Filter").click()
  await page.getByRole("menuitem", { name: "Moved", exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Who sees the skiff?")
  await button(reader, "Filter").click()
  await page.getByRole("menuitem", { name: "Removed" }).click()
  await expect(rows.first()).toContainText("Source removed")
  await rows.first().click()
  await expect(desk.locator(".note-message")).toContainText("Keep the lighthouse in frame.")
  await expect(notes).toContainText("Source removed")
  await button(desk, "Read script").click()
  await toFull(page)
  await expect(notes.locator(".note-message")).toContainText("Keep the lighthouse in frame.")
  await expect(notes).toContainText("Source removed")
})

test("a live paragraph selection follows both format changes with resume disabled", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await open(page)
  const block = project.scenes[1].blocks[1]
  const input = line(page, block.id)
  await input.focus()
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 12, "backward"))
  const dialog = await openFormat(page)
  const toggle = dialog.getByRole("checkbox", { name: "Resume writing" })
  await expect(toggle).not.toBeChecked()
  await toggle.press("Space")
  await button(dialog, expand).click()
  const paragraph = page.locator("#scene-write-" + block.id)
  await expect(paragraph).toBeFocused()
  await expect.poll(() => selection(paragraph)).toEqual([2, 12, "backward"])
  expect(await savedPlace(page, project)).toBeNull()
  await page.keyboard.type("ship")
  await expect(paragraph).toHaveValue("A ship disappears.")
  await page.keyboard.press("Control+s")
  await expect(writer(page).locator("header")).toContainText("Saved")
  await paragraph.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 6, "forward"))
  await page.keyboard.press("Escape")
  await expect(writer(page)).toHaveCount(0)
  await expect(page.locator('[data-current-line="true"]')).toContainText("A ship disappears.")
  await toFull(page)
  await expect(input).toBeFocused()
  await expect.poll(() => selection(input)).toEqual([2, 6, "forward"])
  expect(await savedPlace(page, project)).toBeNull()
  const saved = await request(page, "get", { id: project.id })
  expect(saved.revision).toBe(4)
  expect(saved.scenes[1].blocks[1].text).toBe("A ship disappears.")
  expect(Object.keys(saved).filter((key) => key.startsWith("initial"))).toEqual([])
})

test("paged resume follows a moved paragraph across pages and clamps the selection to new wording", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  await mark(page, project)
  const moved = project.scenes[1].blocks.pop()!
  const scene = makeScene("Dunes")
  scene.blocks = [...Array.from({ length: 164 }, (_, i) => makeBlock("action", "Surf " + i)), {
    ...moved, text: "A🌊B",
  }]
  project.scenes.push(...Array.from({ length: 82 }, (_, i) => makeScene("Station " + i)), scene)
  await request(page, "expandScript", { id: project.id, revision: 1, project })
  const actions: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) actions.push(req.postDataJSON().action)
  })
  await reopen(page, project)
  const paragraph = page.locator("#scene-write-" + moved.id)
  await expect(paragraph).toBeFocused()
  await expectSettledPosition(paragraph)
  await expect.poll(() => selection(paragraph)).toEqual([1, 4, "backward"])
  await expect.poll(() => savedPlace(page, project)).toEqual({
    sceneId: scene.id, blockId: moved.id, start: 1, end: 4, direction: "backward",
  })
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("scriptLineSnapshot")
  expect(actions).not.toContain("saveScriptScene")
  await page.keyboard.press("Escape")
  await expect(page.locator('[data-current-line="true"]')).toContainText("A🌊B")
  await toFull(page)
  await expect(line(page, moved.id)).toBeFocused()
  await expectSettledPosition(line(page, moved.id))
  expect(await selection(line(page, moved.id))).toEqual([1, 4, "backward"])
})

test("the paged reader keeps the selected line until writing, with scene fallback for a deleted line", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  await mark(page, project)
  const dialog = await openFormat(page)
  const toggle = dialog.getByRole("checkbox", { name: "Resume writing" })
  await expect(toggle).toBeChecked()
  await toggle.press("Space")
  await button(dialog, expand).click()
  await expect(page.locator('[data-current-line="true"]')).toContainText("A lone skiff disappears.")
  await expect(writer(page)).toHaveCount(0)
  await button(page, "Edit scene").click()
  const input = page.locator("#scene-write-" + project.scenes[1].blocks[1].id)
  await expect(input).toBeFocused()
  expect(await selection(input)).toEqual([2, 12, "backward"])
  await page.keyboard.press("Escape")
  await expect(writer(page)).toHaveCount(0)
  const key = scriptPlaceKey(project.id, users.editor.username)
  await page.evaluate((key) => {
    const current = JSON.parse(localStorage.getItem(key)!)
    localStorage.setItem(key, JSON.stringify({ ...current, blockId: "deleted" }))
  }, key)
  await reopen(page, project)
  await expect(page.locator(".read-chapter")).toContainText("Surf.")
  await expect(page.locator('[data-current-line="true"]')).toHaveCount(0)
  await expect(writer(page)).toHaveCount(0)
  await page.evaluate((key) => localStorage.setItem(key, "{bad data"), key)
  await reopen(page, project)
  await expect(page.locator(".read-chapter")).toBeVisible()
  await expect(writer(page)).toHaveCount(0)
})

test("paged headings survive a round trip, and small screens wait for an explicit edit", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  const heading = page.locator(".manuscript textarea.slug")
  await heading.fill("EXT. SEA WALL - NIGHT")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await heading.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 13, "forward"))
  const dialog = await openFormat(page)
  await button(dialog, expand).click()
  const slug = writer(page).locator("textarea.slug")
  await expect(slug).toBeFocused()
  expect(await selection(slug)).toEqual([5, 13, "forward"])
  await expect.poll(() => savedPlace(page, project)).toEqual({
    sceneId: project.scenes[1].id, blockId: "", start: 5, end: 13, direction: "forward",
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await reopen(page, project)
  await expect(page.locator(".read-chapter")).toContainText("SEA WALL")
  await expect(writer(page)).toHaveCount(0)
  await button(page, "Edit scene").click()
  await expect(slug).toBeFocused()
  expect(await selection(slug)).toEqual([5, 13, "forward"])
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 1440, height: 900 })
  await toFull(page)
  await expect(heading).toBeFocused()
  expect(await selection(heading)).toEqual([5, 13, "forward"])
})

test("undo and redo follow scene wording across sizes without saving a draft into the navigation state", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  const block = project.scenes[1].blocks[1]
  const input = line(page, block.id)
  const initial = block.text
  const corrected = "A sail appears on the horizon."
  const final = "A sail appears at sunrise."
  await input.fill(corrected)
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const payloads: object[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) payloads.push(req.postDataJSON().payload)
  })
  const dialog = await openFormat(page)
  await dialog.getByRole("checkbox", { name: "Resume writing" }).press("Space")
  await button(dialog, expand).click()
  const paragraph = page.locator("#scene-write-" + block.id)
  await expect(paragraph).toBeFocused()
  await expect(button(writer(page), "Undo")).toBeEnabled()
  await page.keyboard.press("Control+z")
  await expect(paragraph).toHaveValue(initial)
  await page.keyboard.press("Control+Shift+z")
  await expect(paragraph).toHaveValue(corrected)
  await paragraph.fill(final)
  await page.keyboard.press("Control+s")
  await expect(writer(page).locator("header")).toContainText("Saved")
  await page.keyboard.press("Escape")
  await expect(page.locator('[data-current-line="true"]')).toContainText(final)
  await button(page, "Edit scene").click()
  await expect(paragraph).toBeFocused()
  await expect(button(writer(page), "Undo")).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(writer(page)).toHaveCount(0)
  await toFull(page)
  await expect(input).toHaveValue(final)
  await expect(input).toBeFocused()
  expect(JSON.stringify(payloads)).not.toContain(initial)
  expect(JSON.stringify(payloads)).not.toContain("initialVisit")
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(corrected)
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(initial)
  await page.keyboard.press("Control+Shift+z")
  await expect(input).toHaveValue(corrected)
  await page.keyboard.press("Control+Shift+z")
  await expect(input).toHaveValue(final)
  expect(await savedPlace(page, project)).toBeNull()
})

test("localized format actions fit a narrow dialog without covering the heading", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await open(page)
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "de", theme: "light" })))
  await reopen(page, project)
  const { file, pgExpand, close, drResumeScene } = messages.ui
  await button(page, file.de).click()
  await page.getByRole("menuitem", { name: pgExpand.de }).click()
  const dialog = page.getByRole("dialog", { name: pgExpand.de })
  const toggle = dialog.getByRole("checkbox", { name: drResumeScene.de })
  await toggle.press("Space")
  await expect(toggle).toBeChecked()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.evaluate(() => document.fonts.ready)
  const submit = button(dialog, pgExpand.de)
  await expect(submit).toBeInViewport({ ratio: 1 })
  const dismiss = await button(dialog, close.de).boundingBox()
  expect(dismiss).toBeTruthy()
  const overlap = await dialog.getByRole("heading").evaluate((title, box) => {
    const range = document.createRange()
    range.selectNodeContents(title)
    return Array.from(range.getClientRects()).some(
      (r) => r.right > box.x && r.left < box.x + box.width && r.top < box.y + box.height && r.bottom > box.y,
    )
  }, dismiss!)
  expect(overlap).toBe(false)
  expect(await submit.evaluate((el) => el.offsetWidth <= el.parentElement!.clientWidth)).toBe(true)
  await button(dialog, close.de).click()
  await expect(dialog).toHaveCount(0)
})

async function continueInPages(page: Page) {
  const dialog = await openFormat(page)
  const resume = dialog.getByRole("checkbox", { name: "Resume writing" })
  if (!(await resume.isChecked())) await resume.press("Space")
  await button(dialog, expand).click()
  await expect(writer(page)).toBeVisible()
}

test("a split and a move stay reversible after saving and switching editors in either direction", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  const [first, second] = project.scenes[1].blocks
  const input = line(page, second.id)
  await input.focus()
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(12, 12))
  await input.press("Enter")
  await expect(input).toHaveValue(second.text.slice(0, 12))
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const before = await request(page, "get", { id: project.id })
  const tail = before.scenes[1].blocks[2]
  await continueInPages(page)
  const added = page.locator("#scene-write-" + tail.id)
  await expect(added).toBeFocused()
  await page.keyboard.press("Control+z")
  await expect(added).toHaveCount(0)
  await expect(page.locator("#scene-write-" + second.id)).toHaveValue(second.text)
  await page.keyboard.press("Control+Shift+z")
  await expect(added).toHaveValue(tail.text)
  await added.press("Alt+ArrowUp")
  await expect(writer(page).getByLabel("Action 2", { exact: true })).toHaveValue(tail.text)
  await page.keyboard.press("Control+s")
  await expect(writer(page).locator(".sw-state")).toHaveText("Saved")
  await page.keyboard.press("Escape")
  await expect(writer(page)).toHaveCount(0)
  await toFull(page)
  await expect(line(page, tail.id)).toBeFocused()
  const order = () => page.locator(".manuscript textarea[id^='b-']").evaluateAll((els) => els.map((el) => el.id.slice(2)))
  await expect.poll(order).toEqual([first.id, tail.id, second.id])
  await page.keyboard.press("Control+z")
  await expect.poll(order).toEqual([first.id, second.id, tail.id])
  await page.keyboard.press("Control+z")
  await expect.poll(order).toEqual([first.id, second.id])
  await expect(input).toHaveValue(second.text)
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(order).toEqual([first.id, second.id, tail.id])
})

test("undo a saved deletion of a recorded line after reopening and keep its timing and translations", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night ferry", "Radio cabin")
  project.characters = [{ id: "operator", name: "Janet", description: "", color: "#447799" }]
  const cue = {
    ...makeBlock("dialogue", "Can you hear me?", "operator"),
    timing: { durationMs: 1800 },
    meta: { voice: "recorded", translations: { it: { status: "final", text: "Mi senti?" } } },
  } as const
  project.scenes[0].blocks = [makeBlock("action", "The radio crackles."), cue]
  const saved = await request(page, "save", { project })
  await reopen(page, saved)
  await line(page, cue.id).focus()
  await continueInPages(page)
  const paragraph = page.locator("#scene-write-" + cue.id)
  const dialog = writer(page)
  await expect(paragraph).toBeFocused()
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Save changes").click()
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  await expect(dialog.getByLabel("Action 1", { exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await button(page, "Edit scene").click()
  await expect(button(dialog, "Undo")).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await toFull(page)
  await line(page, project.scenes[0].blocks[0].id).focus()
  await continueInPages(page)
  await expect(button(dialog, "Undo")).toBeEnabled()
  await page.keyboard.press("Control+z")
  await expect(paragraph).toHaveValue(cue.text)
  await expect(button(dialog, "Janet")).toBeVisible()
  const saving = page.waitForRequest((req) => req.url().endsWith("/api/call") && req.postDataJSON().action === "saveScriptScene")
  await button(dialog, "Save").click()
  const sent = (await saving).postDataJSON().payload.blocks[1]
  expect(sent.restore).toEqual({ revision: 2, position: 0 })
  expect(sent.meta).toBeUndefined()
  expect(sent.timing).toBeUndefined()
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  await expect(paragraph).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await toFull(page)
  await expect(line(page, cue.id)).toHaveValue(cue.text)
  const result = await request(page, "get", { id: project.id })
  expect(result.scenes[0].blocks).toEqual(saved.scenes[0].blocks)
  await page.keyboard.press("Control+Shift+z")
  await expect(line(page, cue.id)).toHaveCount(0)
  await page.keyboard.press("Control+z")
  await expect(line(page, cue.id)).toHaveValue(cue.text)
})

test("editing both ends of a restored cue keeps the original word bold after saving in pages", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Signal check", "Radio cabin")
  project.characters = [{ id: "operator", name: "Janet", description: "", color: "#447799" }]
  const cue = makeBlock("dialogue", "Say RED now", "operator")
  cue.emphasis = [{ start: 4, end: 7, bold: true }]
  cue.timing = { durationMs: 1800, gapMs: 300 }
  cue.meta = { voice: "recorded", translations: { it: { status: "final", text: "Di' ROSSO ora" } } }
  project.scenes[0].blocks = [makeBlock("action", "The radio crackles."), cue]
  const saved = await request(page, "save", { project })
  await reopen(page, saved)
  await line(page, cue.id).focus()
  await continueInPages(page)
  const dialog = writer(page)
  const paragraph = dialog.locator("#scene-write-" + cue.id)
  await expect(paragraph).toBeFocused()
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Save changes").click()
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  await expect(paragraph).toHaveCount(0)
  await page.keyboard.press("Control+z")
  await expect(paragraph).toHaveValue(cue.text)
  await paragraph.press("Home")
  await page.keyboard.insertText("!")
  await paragraph.press("End")
  await page.keyboard.insertText("?")
  await expect(paragraph).toHaveValue("!Say RED now?")
  await expect(dialog.locator(".emphasis-text span")).toHaveText("RED")
  let reads = 0
  const writes: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "referenceRead" && payload.revision === 2 && ++reads === 1) return route.abort()
    if (action === "saveScriptScene" || action === "checkScriptSceneSave") writes.push(action)
    return route.continue()
  })
  await paragraph.press("Control+s")
  await expect(dialog.locator(".sw-error")).toBeVisible()
  await expect(dialog.locator(".sw-head")).toContainText("Revision 3")
  await expect(paragraph).toHaveValue("!Say RED now?")
  expect(writes).toEqual([])
  await paragraph.press("Control+s")
  await expect(dialog.locator(".sw-head")).toContainText("Revision 4")
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  expect(reads).toBe(2)
  expect(writes).toEqual(["saveScriptScene"])
  await expect(dialog.locator(".emphasis-text span")).toHaveText("RED")
  await button(dialog, "Read script").click()
  await expect(dialog).toHaveCount(0)
  await toFull(page)
  await expect(line(page, cue.id)).toHaveValue("!Say RED now?")
  const result = await request(page, "get", { id: saved.id })
  expect(result.scenes[0].blocks[1]).toEqual({
    ...cue, text: "!Say RED now?", emphasis: [{ start: 5, end: 8, bold: true }],
    meta: { voice: "pickup", translations: { it: { status: "review", text: "Di' ROSSO ora" } } },
  })
})

test("scene undo stays local in pages and follows the affected scene after returning to the manuscript", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  const harbor = project.scenes[0].blocks[0]
  const cliff = project.scenes[1].blocks[0]
  const action = (id: string) => page.locator("#scene-write-" + id)
  const dialog = writer(page)
  const finish = async () => {
    await page.keyboard.press("Control+s")
    await expect(dialog.locator(".sw-state")).toHaveText("Saved")
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  }
  await line(page, cliff.id).fill("Wind in the grass.")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await continueInPages(page)
  await action(cliff.id).fill("Gulls above the cliff.")
  await finish()
  await button(page, "Previous scene").click()
  await button(page, "Edit scene").click()
  await expect(button(dialog, "Undo")).toBeDisabled()
  await action(harbor.id).fill("A bell rings.")
  await page.keyboard.press("Control+s")
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  await action(harbor.id).fill("A buoy rings.")
  await finish()
  const reader = page.locator(".script-browser")
  await expect(button(reader, "Edit scene")).toBeFocused()
  await page.keyboard.press("Control+[")
  await expect(reader.locator(".read-chapter")).toContainText("Gulls above the cliff.")
  await expect(button(reader, "Edit scene")).toBeFocused()
  await page.keyboard.press("Control+]")
  await expect(reader.locator(".read-chapter")).toContainText("A buoy rings.")
  await expect(button(reader, "Edit scene")).toBeFocused()
  await page.keyboard.press("Control+[")
  await expect(reader.locator(".read-chapter")).toContainText("Gulls above the cliff.")
  await button(page, "Edit scene").click()
  await expect(action(cliff.id)).toHaveValue("Gulls above the cliff.")
  await page.keyboard.press("Control+z")
  await expect(action(cliff.id)).toHaveValue("Wind in the grass.")
  await finish()
  await expect(page.locator(".read-chapter")).toContainText("Wind in the grass.")
  await toFull(page)
  await expect(line(page, cliff.id)).toHaveValue("Wind in the grass.")
  await page.keyboard.press("Control+z")
  await expect(line(page, harbor.id)).toHaveValue("A bell rings.")
  await expect(line(page, harbor.id)).toBeFocused()
  await page.keyboard.press("Control+z")
  await expect(line(page, harbor.id)).toHaveValue(harbor.text)
  await page.keyboard.press("Control+z")
  await expect(line(page, cliff.id)).toHaveValue(cliff.text)
  await expect(line(page, cliff.id)).toBeFocused()
  for (const [id, text] of [
    [cliff.id, "Wind in the grass."], [harbor.id, "A bell rings."],
    [harbor.id, "A buoy rings."], [cliff.id, "Gulls above the cliff."],
  ]) {
    await page.keyboard.press("Control+Shift+z")
    await expect(line(page, id)).toHaveValue(text)
  }
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const result = await request(page, "get", { id: project.id })
  expect(result.scenes.map((s) => s.blocks[0].text)).toEqual(["A buoy rings.", "Gulls above the cliff."])
})

test("unsent replies stay with their own threads through both editor switches and a lost acknowledgement", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const draft = makeProject("Night crew", "Boardwalk")
  draft.scenes.push(makeScene("Clock tower"))
  const project = await request(page, "save", { project: draft })
  const questions = ["Can she see the clock?", "What time is it?"]
  for (const [i, scene] of project.scenes.entries()) {
    await request(page, "reviewCreate", {
      id: project.id, body: questions[i], requestId: crypto.randomUUID(), priority: "normal", assignee: "",
      anchor: { revision: project.revision, sceneId: scene.id, targetId: scene.id, kind: "scene" },
    })
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const notes = page.locator(".review-panel")
  const reply = notes.getByRole("textbox", { name: "Reply", exact: true })
  const cards = notes.locator(".note-card")
  const first = "The clock is hidden by the awning.\nKeep this private for now."
  const second = "Midnight. 夜の駅"
  const revised = second + " · Hold for a beat."
  const sent: { requestId: string; threadId: number; body: string }[] = []
  const leaks: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "reviewReply") {
      sent.push(payload)
      if (sent.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        return route.abort("failed")
      }
    } else if (JSON.stringify(payload)?.includes("The clock is hidden") || JSON.stringify(payload)?.includes("Midnight.")) {
      leaks.push(action)
    }
    await route.continue()
  })
  await button(page, "Comments").click()
  await cards.filter({ hasText: questions[0] }).click()
  await reply.fill(first)
  await button(notes, "Back").click()
  await cards.filter({ hasText: questions[1] }).click()
  await reply.fill(second)
  await button(await openFormat(page), expand).click()
  const desk = page.locator(".pg-review")
  const reader = page.locator(".script-browser")
  await expect(desk.locator(".note-message")).toContainText(questions[1])
  await expect(reply).toHaveValue(second)
  await reply.fill(revised)
  await button(desk, "Read script").click()
  const rows = reader.locator(".pg-threads").getByRole("option")
  await rows.filter({ hasText: questions[0] }).click()
  await expect(reply).toHaveValue(first)
  await button(desk, "Read script").click()
  await button(reader, "Projects").click()
  const leave = page.getByRole("dialog", { name: "Projects", exact: true })
  await expect(leave).toContainText("discard unsent comments")
  await button(leave, "Cancel").click()
  await rows.filter({ hasText: questions[1] }).click()
  await expect(reply).toHaveValue(revised)
  expect(sent).toHaveLength(0)
  await reply.press("Control+Enter")
  await expect(notes.locator(".note-error")).toBeVisible()
  await expect(reply).toHaveValue(revised)
  await button(desk, "Read script").click()
  await toFull(page)
  await expect(reply).toHaveValue(revised)
  await expect(notes.locator(".note-message").last()).toContainText(revised)
  await reply.press("Control+Enter")
  await expect(reply).toHaveValue("")
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0])
  await expect(notes.locator(".note-message")).toHaveCount(2)
  await button(notes, "Back").click()
  await cards.filter({ hasText: questions[0] }).click()
  await expect(reply).toHaveValue(first)
  await reply.press("Control+Enter")
  await expect(reply).toHaveValue("")
  await expect(notes.locator(".note-message")).toHaveCount(2)
  expect(sent[2].threadId).not.toBe(sent[0].threadId)
  expect(sent[2].body).toBe(first)
  expect(leaks).toEqual([])
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/The clock is hidden|Midnight\./)
  await button(await openFormat(page), expand).click()
  await expect(desk.locator(".note-message")).toHaveCount(2)
  await expect(reply).toHaveValue("")
  await button(desk, "Read script").click()
  await button(reader, "Projects").click()
  await expect(reader).toHaveCount(0)
  await expect(button(page, project.title)).toBeVisible()
})
