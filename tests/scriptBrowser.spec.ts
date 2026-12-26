import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { wave } from "./wave"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

function script() {
  const p = makeProject("Tide Table", "Fog Bank")
  p.characters = [{ id: "a", name: "Dan", description: "", color: "#84cebe" }]
  p.scenes = Array.from({ length: 97 }, (_, n) => {
    const scene = makeScene(n === 0 ? "Fog Bank" : n === 86 ? "Signal Hill" : "Channel " + (n + 1))
    scene.notes = "Continuity notes for the sound team. ".repeat(83)
    scene.heading = n === 86 ? "EXT. CAFÉ – DAWN" : "INT. LIGHTHOUSE – NIGHT"
    scene.synopsis = "The radio falls silent. Dan has to decide whether to leave the lamp unattended."
    scene.status = n === 0 || n === 86 ? "review" : "draft"
    scene.blocks = [
      makeBlock("action", "A ripple passes under the door."),
      makeBlock("parenthetical", "into the radio", "a"),
      makeBlock("dialogue", "Can you hear me on channel " + (n + 1) + "?", "a"),
    ]
    return scene
  })
  p.scenes[0].choices = [
    { id: "signal", label: "Follow the signal", target: p.scenes[86].id, condition: "", effect: "" },
  ]
  return p
}
async function save(page: Page, project = script()): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "save", payload: { project } },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const read = (page: Page) => button(page, "Read script · Tide Table").click()
const panel = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("a paged project opens directly and offers revision-scoped library actions", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  const result = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action: "createPagedScript", payload: { project: script() }, username: users.editor.username },
  })
  expect(result.ok()).toBe(true)
  const requests: string[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call")) requests.push(request.postDataJSON().action)
  })
  await button(page, "Refresh projects").click()
  await expect(button(page, "Duplicate · Tide Table")).toBeEnabled()
  await expect(button(page, "Archive · Tide Table")).toBeEnabled()
  await expect(button(page, "Read script · Tide Table")).toHaveCount(0)
  await button(page, "Tide Table").click()
  const dialog = panel(page)
  await expect(dialog.locator(".read-chapter")).toContainText("channel 1?")
  await expect(button(dialog, "Open scene in script")).toHaveCount(0)
  await button(dialog, "Follow the signal").click()
  await expect(dialog.locator(".read-chapter")).toContainText("channel 87?")
  expect(requests).toContain("scriptScene")
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
})

test("read only the requested pages and scenes, follow a choice and return to filtered results", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await save(page)
  await button(page, "Refresh projects").click()
  const requests: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.method() === "POST") requests.push(r.postDataJSON().action)
  })
  await read(page)
  const dialog = panel(page)
  const body = dialog.locator(".read-chapter")
  await expect(body).toContainText("channel 1?")
  await expect(body.locator("b")).toHaveText("Dan")
  await expect(body).toContainText("(into the radio)")
  const rows = dialog.getByRole("option")
  await expect(rows).toHaveCount(40)
  await capture(page, "desktop")
  await button(dialog, "Next page of scenes").click()
  await expect(body).toContainText("channel 41?")
  await button(dialog, "Previous scene").click()
  await expect(body).toContainText("channel 40?")
  await expect(rows.last()).toHaveAttribute("aria-selected", "true")
  await expect(rows.last()).toBeInViewport({ ratio: 0.95 })
  await button(dialog, "Next scene").click()
  await expect(body).toContainText("channel 41?")
  await rows.nth(4).click()
  await expect(body).toContainText("channel 45?")
  const query = dialog.getByRole("searchbox")
  await query.fill("absent")
  await expect(rows).toHaveCount(0)
  await expect(dialog.locator(".pg-right")).toContainText("No matches")
  await query.fill("cafe\u0301")
  await expect(body).toContainText("channel 87?")
  await button(dialog, "Clear").click()
  await expect(rows).toHaveCount(40)
  await button(dialog, "Status · All").click()
  await page.getByRole("menuitem", { name: "In review" }).click()
  await expect(rows).toHaveCount(2)
  await expect(button(dialog, "Status · In review")).toBeVisible()
  await button(dialog, "Follow the signal").click()
  await expect(body).toContainText("channel 87?")
  await expect(rows).toHaveCount(17)
  await button(dialog, "Back").click()
  await expect(body).toContainText("channel 1?")
  await expect(rows).toHaveCount(2)
  await button(dialog, "Next scene").click()
  await expect(body).toContainText("channel 87?")
  expect(requests).toContain("scriptPage")
  expect(requests).toContain("scriptScene")
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
  await button(dialog, "Open scene in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Signal Hill")
  expect(requests.filter((r) => r === "openProject")).toHaveLength(1)
})

test("a concurrent revision invalidates both panes and requires an explicit reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await save(page)
  await button(page, "Refresh projects").click()
  await read(page)
  const dialog = panel(page)
  await expect(dialog.locator(".read-chapter")).toContainText("channel 1?")
  project.scenes[0].blocks[2].text = "This is the second take."
  await save(page, project)
  await button(dialog, "Next scene").click()
  await expect(dialog.getByRole("alert")).toContainText("The script changed")
  await expect(dialog.getByRole("option")).toHaveCount(0)
  await expect(dialog.locator(".read-chapter")).toHaveCount(0)
  await button(dialog, "Load latest").click()
  await expect(dialog.locator(".read-chapter")).toContainText("second take")
  await page.setViewportSize({ width: 390, height: 700 })
  await button(dialog, "Scenes").click()
  const search = dialog.getByRole("searchbox")
  await search.fill("Signal Hill")
  await expect(dialog.getByRole("option")).toHaveCount(1)
  await capture(page, "narrow")
  const geometry = await search.evaluate((input) => {
    const group = input.closest(".search-field__group")!
    const icon = group.querySelector("svg")!.getBoundingClientRect()
    const field = input.getBoundingClientRect()
    return {
      width: icon.width,
      clearance: field.left + parseFloat(getComputedStyle(input).paddingLeft) - icon.right,
      offset: Math.abs(icon.top + icon.height / 2 - field.top - field.height / 2),
    }
  })
  expect(geometry.width).toBeGreaterThanOrEqual(12)
  expect(geometry.clearance).toBeGreaterThanOrEqual(3)
  expect(geometry.offset).toBeLessThan(2)
  await dialog.getByRole("option").click()
  await expect(dialog.locator(".read-chapter")).toBeVisible()
  await expect(dialog.locator(".read-chapter")).toContainText("channel 87?")
  await button(dialog, "Projects").click()
  await expect(dialog).toHaveCount(0)
})

test("a late scene response cannot replace a newer selection in the light theme", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await save(page)
  await button(page, "Refresh projects").click()
  await button(page, "Settings").click()
  const settings = page.getByRole("dialog")
  await settings.getByRole("button", { name: /Dark/ }).click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(settings, "Close").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await read(page)
  const dialog = panel(page)
  const text = dialog.locator(".read-chapter")
  await expect(text).toContainText("channel 1?")
  await capture(page, "light")
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  let called!: () => void
  const waiting = new Promise<void>((resolve) => {
    called = resolve
  })
  await page.route("**/api/call", async (route) => {
    const request = route.request().postDataJSON()
    if (request.action !== "scriptScene" || request.payload.position !== 1) return route.continue()
    const response = await route.fetch()
    called()
    await slow
    await route.fulfill({ response })
  })
  const lateReply = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/call")) return false
    const request = response.request().postDataJSON()
    return request.action === "scriptScene" && request.payload.position === 1
  })
  const rows = dialog.getByRole("option")
  try {
    await rows.nth(1).click()
    await waiting
    await expect(button(dialog, "Open scene in script")).toBeDisabled()
    await rows.nth(2).click()
    await expect(text).toContainText("channel 3?")
  } finally {
    release()
  }
  await (await lateReply).finished()
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await expect(text).toContainText("channel 3?")
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true")
})

test.describe("workspace library", () => {
  test.use({ managed: false })
  test("handle shortcuts as soon as a reopened script can receive keys", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    await page.addInitScript(() => {
      // Dispatch once, at the first DOM checkpoint with an editable paragraph.
      // Waiting for a second event loop turn can hide a late listener on GTK.
      const ready = new MutationObserver(() => {
        if (!document.querySelector(".manuscript .paragraph textarea")) return
        ready.disconnect()
        const event = new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(event)
        document.documentElement.dataset.firstKeyHandled = String(event.defaultPrevented)
      })
      ready.observe(document, { childList: true, subtree: true })
    })
    await page.reload()
    await expect(page.locator("html")).toHaveAttribute("data-first-key-handled", "true")
    await expect(page.getByRole("dialog")).toBeVisible()
  })

  test("open a different project at the scene selected in the reader", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    await save(page)
    await page.getByRole("button", { name: /^Projects · .+/ }).click()
    await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
    await read(page)
    const dialog = panel(page)
    await button(dialog, "Follow the signal").click()
    await expect(dialog.locator(".read-chapter")).toContainText("channel 87?")
    await button(dialog, "Open scene in script").click()
    await expect(page.locator(".scene-title")).toHaveText("Signal Hill")
  })
})

const correction = (page: Page) => page.getByRole("dialog", { name: "Edit paragraph", exact: true })

test("find paragraphs on later pages and correct text without fetching a project", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const draft = script()
  draft.scenes[86].blocks[0].text = "The second channel goes quiet."
  const p = await save(page, draft)
  await button(page, "Refresh projects").click()
  const requests: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.method() === "POST") requests.push(r.postDataJSON().action)
  })
  await read(page)
  const dialog = panel(page)
  await expect(dialog.locator(".read-chapter")).toContainText("channel 1?")
  const initialReads = requests.filter((action) => action === "scriptScene").length
  await dialog.getByRole("tab", { name: "Script text" }).click()
  await expect(dialog.locator(".read-chapter")).toContainText("channel 1?")
  expect(requests.filter((action) => action === "scriptScene")).toHaveLength(initialReads)
  const find = dialog.getByRole("searchbox")
  await find.fill("CHANNEL")
  const hits = dialog.getByRole("option")
  await expect(hits).toHaveCount(40)
  await expect(hits.first().locator("mark")).toHaveText("channel")
  expect(requests.filter((action) => action === "scriptPage")).toHaveLength(2)
  await button(dialog, "Next page of scenes").click()
  await expect(hits.first()).toContainText("channel 41")
  await button(dialog, "Next page of scenes").click()
  await expect(hits).toHaveCount(18)
  await hits.nth(6).click()
  const line = dialog.locator(".read-block[data-current-line]")
  await expect(line).toContainText("second channel")
  const reads = () => requests.filter((r) => r === "scriptScene").length
  const before = reads()
  await button(dialog, "Next match").click()
  await expect(line).toContainText("channel 87?")
  expect(reads()).toBe(before)
  await capture(page, "paragraph-hits")
  await button(line, "Edit paragraph · 3").click()
  const editor = correction(page)
  const field = editor.getByRole("textbox")
  await expect(field).toHaveValue("Can you hear me on channel 87?")
  await expect(field).toBeFocused()
  await page.keyboard.press("z")
  await expect(field).toHaveValue(/z/)
  const saveChanges = button(editor, "Save changes")
  await expect(saveChanges).toHaveAttribute("aria-keyshortcuts", /Control\+S Meta\+S/)
  await expect(saveChanges.locator("kbd")).toHaveText(/^(Ctrl S|⌘S)$/)
  await field.fill("Is the light still on?")
  await capture(page, "paragraph-edit")
  await field.press("Control+s")
  await expect(editor).toHaveCount(0)
  await expect(line).toContainText("Is the light still on?")
  await button(dialog, "Back").click()
  await expect(find).toHaveValue("CHANNEL")
  await expect(hits).toHaveCount(17)
  await expect(hits.nth(7)).toHaveAttribute("aria-selected", "true")
  await expect(line).toContainText("channel 88?")
  expect(requests.filter((r) => r === "saveParagraph")).toHaveLength(1)
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
  await find.fill("still on?")
  await expect(hits).toHaveCount(1)
  await expect(line).toContainText("Is the light still on?")
  await button(dialog, "Open scene in script").click()
  await expect(page.locator("#b-" + p.scenes[86].blocks[2].id)).toHaveValue("Is the light still on?")
})

test("Back follows a draft translation across the page boundary after an earlier match leaves the queue", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Tide Table", "Fog Bank")
  project.scenes[0].blocks = Array.from({ length: 44 }, (_, i) => {
    const block = makeBlock("action", "Signal " + (i + 1) + ".")
    block.meta = { translations: { fr: { text: "Balise " + (i + 1), status: i === 43 ? "final" : "draft" } } }
    return block
  })
  const { origin } = new URL(page.url())
  const result = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action: "createPagedScript", payload: { project }, username: users.editor.username },
  })
  expect(result.ok()).toBe(true)
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const reader = panel(page)
  await expect(reader.locator(".read-chapter")).toContainText("Signal 41.")
  await reader.getByRole("tab", { name: "Script text" }).click()
  await button(reader, "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await filters.getByRole("combobox", { name: "Target language" }).fill("fr")
  await page.getByRole("option", { name: "fr", exact: true }).click()
  await filters.getByRole("button", { name: /Translation status/ }).click()
  await page.getByRole("option", { name: "Draft", exact: true }).click()
  await button(filters, "Show results").click()
  const query = reader.getByRole("searchbox")
  const hits = reader.getByRole("option")
  const current = reader.locator(".read-block[data-current-line]")
  await query.fill("Signal")
  await expect(hits.first().locator("mark")).toHaveText("Signal")
  await expect(reader.locator(".pagination")).toContainText("1–40 / 43")
  await button(reader, "Next page of scenes").click()
  await expect(current).toContainText("Signal 41.")
  await expect(hits.first()).toHaveAttribute("aria-selected", "true")

  // Edit a neighbour in the same scene without selecting a different search result.
  await button(reader, "Edit paragraph · 40").click()
  const editor = correction(page)
  await expect(editor.getByRole("textbox")).toHaveValue("Signal 40.")
  await editor.getByRole("textbox").fill("The beacon goes dark.")
  await button(editor, "Save changes").click()
  await expect(current).toContainText("The beacon goes dark.")
  const reads: { action: string; payload: Record<string, unknown> }[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) reads.push(r.postDataJSON())
  })
  await button(reader, "Back").click()
  await expect(query).toHaveValue("Signal")
  await expect(reader.locator(".pg-active-filter")).toContainText("fr · Draft")
  await expect(reader.locator(".pagination")).toContainText("1–40 / 42")
  await expect(hits.last()).toHaveAttribute("aria-selected", "true")
  await expect(hits.last()).toContainText("Balise 41")
  await expect(current).toContainText("Signal 41.")
  const pages = reads.filter((r) => r.action === "scriptPage").map((r) => r.payload)
  expect(pages.map((p) => p.offset)).toEqual([40, 0])
  expect(pages[1]).toMatchObject({
    revision: 2,
    matchTarget: { sceneId: project.scenes[0].id, lineId: project.scenes[0].blocks[40].id },
  })
  expect(reads.some((r) => ["get", "openProject", "scriptTransfer"].includes(r.action))).toBe(false)
  await button(reader, "Go forward").click()
  await expect(current).toContainText("The beacon goes dark.")
  await expect(query).toHaveValue("")
})

test("compare a concurrent paragraph before replacing it and keep a cancelled draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await save(page)
  await button(page, "Refresh projects").click()
  await read(page)
  await button(panel(page), "Edit paragraph · 1").click()
  const dialog = correction(page)
  const field = dialog.getByRole("textbox")
  await field.fill("Dan turns the radio off.")
  await button(dialog, "Cancel").click()
  await expect(dialog.getByRole("alert")).toContainText("Unsaved changes")
  await button(dialog, "Keep editing").click()
  await expect(field).toHaveValue("Dan turns the radio off.")
  p.scenes[0].blocks[0].text = "Dan puts the radio down."
  await save(page, p)
  await button(dialog, "Save changes").click()
  await expect(dialog.getByRole("status")).toContainText("Dan puts the radio down.")
  await expect(field).toHaveValue("Dan turns the radio off.")
  await expect(button(dialog, "Save changes")).toBeDisabled()
  await page.setViewportSize({ width: 390, height: 700 })
  await capture(page, "paragraph-review")
  await dialog.getByText("Replace the current paragraph with my wording").click()
  await button(dialog, "Save changes").click()
  await expect(dialog).toHaveCount(0)
  await expect(panel(page).locator(".read-block[data-current-line]")).toContainText(
    "Dan turns the radio off.",
  )
  await page.setViewportSize({ width: 1280, height: 740 })
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 3")
})

test.describe("editing alongside the open script", () => {
  test.use({ managed: false })
  test("a library correction updates the open editor and undo history", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    const p = await save(page)
    async function openReader() {
      await page.getByRole("button", { name: /^Projects · .+/ }).click()
      await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
      await read(page)
      await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
    }
    await openReader()
    await button(panel(page), "Open scene in script").click()
    await expect(page.locator(".scene-title")).toHaveText("Fog Bank")
    await openReader()
    await button(panel(page), "Edit paragraph · 3").click()
    const editor = correction(page)
    const field = editor.getByRole("textbox")
    await field.fill("Listen to the static.")
    expect(
      await page.evaluate(() =>
        window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })),
      ),
    ).toBe(false)
    await button(editor, "Keep editing").click()
    await button(editor, "Save changes").click()
    await expect(panel(page).locator(".read-chapter")).toContainText("Listen to the static.")
    await button(panel(page), "Projects").click()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const active = page.locator("#b-" + p.scenes[0].blocks[2].id)
    await expect(active).toHaveValue("Listen to the static.")
    await page.keyboard.press("Control+z")
    await expect(active).toHaveValue("Can you hear me on channel 1?")
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    await page.reload()
    await expect(active).toHaveValue("Can you hear me on channel 1?")
  })
})

test("a removed paragraph never redirects a correction to its neighbor", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await save(page)
  await button(page, "Refresh projects").click()
  await read(page)
  await button(panel(page), "Edit paragraph · 1").click()
  const editor = correction(page)
  const text = editor.getByRole("textbox")
  await text.fill("No one moves.")
  p.scenes[0].blocks.shift()
  await save(page, p)
  await button(editor, "Save changes").click()
  await expect(editor.getByRole("alert")).toBeVisible()
  await expect(text).toHaveValue("No one moves.")
  await button(editor, "Cancel").click()
  await button(editor, "Discard").click()
  await button(panel(page), "Next scene").click()
  await button(panel(page), "Load latest").click()
  await expect(panel(page).locator(".read-block p").first()).toHaveText("(into the radio)")
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 2")
})

test("copy limits follow escaped UTF-8 bytes in the proposed title before submission", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await save(page)
  await button(page, "Refresh projects").click()
  let writes = 0
  await page.route("**/api/call", async (route) => {
    const action = route.request().postDataJSON().action
    if (action === "copyScript") writes++
    if (action !== "scriptCopyInfo") return route.continue()
    const response = await route.fetch()
    const info = await response.json()
    // Leave four bytes for a title without a multi-megabyte browser fixture.
    if (!info.pending) info.limits.bytes = info.bytes + 4
    await route.fulfill({ response, json: info })
  })
  await button(page, "Duplicate · Tide Table").click()
  const dialog = page.getByRole("dialog", { name: "Duplicate", exact: true })
  const name = dialog.getByLabel("Project name")
  const full = dialog.getByRole("radio", { name: "Full editor" })
  const submit = button(dialog, "Create copy")
  await expect(full).toBeDisabled()
  await expect(submit).toBeDisabled()
  await expect(dialog.locator(".sf-limit")).toContainText("Limit exceeded")
  await expect(dialog.locator(".label").filter({ has: page.locator(".sf-limit") })).toHaveCSS("opacity", "1")
  await name.fill('é"')
  await expect(full).toBeEnabled()
  await expect(submit).toBeEnabled()
  await name.fill('é"A')
  await expect(full).toBeDisabled()
  await expect(submit).toBeDisabled()
  await dialog.getByText("Paged script", { exact: true }).click()
  await expect(submit).toBeEnabled()
  await button(dialog, "Cancel").click()
  await expect(dialog).toBeHidden()
  expect(writes).toBe(0)
})

test("a new revision invalidates a copy preview and preserves the chosen name", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await save(page)
  await button(page, "Refresh projects").click()
  await button(page, "Duplicate · Tide Table").click()
  const dialog = page.getByRole("dialog", { name: "Duplicate", exact: true })
  const name = dialog.getByLabel("Project name")
  await name.fill("Clean script")
  await dialog.getByText("Paged script", { exact: true }).click()
  await expect(button(dialog, "Create copy")).toBeEnabled()
  project.scenes[0].blocks[0].text = "The room is empty."
  await save(page, project)
  await button(dialog, "Create copy").click()
  await expect(dialog.getByRole("alert")).toContainText("script changed")
  await expect(name).toHaveValue("Clean script")
  await expect(button(dialog, "Create copy")).toBeDisabled()
  await button(dialog, "Load latest").click()
  await expect(dialog.locator(".sf-source")).toContainText("Revision 2")
  await expect(name).toHaveValue("Clean script")
  await expect(dialog.getByRole("radio", { name: "Paged script" })).toBeChecked()
  await button(dialog, "Create copy").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("The room is empty.")
  await button(panel(page), "Projects").click()
  await expect(page.locator(".project-link")).toHaveCount(2)
})

test.describe("local library copies", () => {
  test.use({ managed: false })
  test("read a paged copy without replacing the open project and restore it after archiving", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    const active = await page.locator(".project-select").innerText()
    await save(page)
    await page.getByRole("button", { name: /^Projects · .+/ }).click()
    await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
    await button(page, "Duplicate · Tide Table").click()
    const dialog = page.getByRole("dialog", { name: "Duplicate", exact: true })
    await dialog.getByLabel("Project name").fill("Watch log")
    await dialog.getByText("Paged script", { exact: true }).click()
    await button(dialog, "Create copy").click()
    await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
    await button(panel(page), "Projects").click()
    const row = page.locator(".library-item").filter({ hasText: "Watch log" })
    await button(row, "Archive").click()
    await button(page.getByRole("dialog", { name: "Archive", exact: true }), "Archive").click()
    await expect(row).toHaveCount(0)
    await button(page, "Archived").click()
    await row.locator(".project-row").click()
    await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
    await button(panel(page), "Projects").click()
    await expect(row).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.locator(".project-select")).toHaveText(active)
  })
})

test.describe("paragraph filters", () => {
  const project = script()
  project.characters.push(
    { id: "b", name: "Mara", description: "", color: "#be8a58" },
    { id: "c", name: "Mara", description: "", color: "#5c8e72" },
  )
  for (const [i, scene] of project.scenes.entries()) {
    const line = scene.blocks[2]
    line.speaker = i % 2 ? "b" : "a"
    line.meta = {
      voice: i < 3 ? "pickup" : "recorded",
      listener: i === 96 ? "c" : i % 2 ? "a" : "b",
      direction: "Through the radio, barely audible.",
    }
  }
  const head = {
    format: "plotema-script/1",
    sceneCount: project.scenes.length,
    project: { ...project, scenes: [] },
  }
  test.use({
    managed: false,
    pagedScript: [head, ...project.scenes].map((s) => JSON.stringify(s)).join("\n"),
  })

  const box = (p: Page, name: string) => p.getByRole("dialog", { name, exact: true })
  const filters = (p: Page) => box(p, "Paragraph filters")
  const recording = (p: Page) => box(p, "Recording status")
  const active = (p: Page) => panel(p).locator(".read-block[data-current-line]")
  async function begin(page: Page) {
    await page.getByRole("button", { name: /^Tide Table Paged script/ }).click()
    await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
    await panel(page).getByRole("tab", { name: "Script text" }).click()
    await button(panel(page), "Paragraph filters").click()
  }
  async function pickVoice(page: Page, label: string, take = false) {
    await (take ? recording(page) : filters(page)).locator(".select__trigger").last().click()
    await page.getByRole("option", { name: label, exact: true }).click()
  }

  test("combine speaker and listener across pages and keep the conversation when returning", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const actions: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
    })
    await begin(page)
    await button(filters(page), "Speaker").click()
    const search = box(page, "Speaker").getByRole("searchbox")
    await search.fill("Dan")
    await expect(box(page, "Speaker").getByRole("option")).toHaveCount(1)
    await search.press("Enter")
    await button(filters(page), "Listener").click()
    const options = box(page, "Listener").getByRole("option")
    await expect(options).toHaveCount(3)
    await box(page, "Listener").getByRole("option", { name: "Mara · b", exact: true }).click()
    await expect(box(page, "Listener")).toHaveCount(0)
    await button(filters(page), "Show results").click()
    const summary = panel(page).locator(".pagination")
    await expect(summary).toContainText("/ 48")
    await button(panel(page), "Paragraph filters").click()
    await filters(page).getByText("Include replies in the other direction").click()
    await capture(page, "line-filters")
    await button(filters(page), "Show results").click()
    await expect(summary).toContainText("/ 96")
    const matches = panel(page).getByRole("option")
    await expect(matches.nth(1)).toContainText("Mara")
    await expect(matches.nth(1)).toContainText("Pickup")
    await expect(matches.nth(1).locator("mark")).toHaveCount(0)
    await capture(page, "conversation")
    await button(panel(page), "Next page of scenes").click()
    await expect(active(page)).toContainText("channel 41?")
    await button(panel(page), "Previous page of scenes").click()
    await button(panel(page), "Follow the signal").click()
    await expect(panel(page).locator(".read-chapter")).toContainText("channel 87?")
    await button(panel(page), "Back").click()
    await expect(summary).toContainText("/ 96")
    await panel(page).getByRole("searchbox").fill("channel 23?")
    await expect(active(page)).toContainText("channel 23?")
    await expect(matches).toHaveCount(1)
    await button(panel(page), "Clear filters").click()
    await expect(panel(page).getByRole("searchbox")).toHaveValue("channel 23?")
    expect(actions).not.toContain("get")
    expect(actions).not.toContain("openProject")
    expect(actions).toContain("scriptCharacters")
  })

  test("translated reader commands fit at 1280px and keep keyboard focus when resizing", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await page.evaluate(() =>
      localStorage.setItem("preferences", JSON.stringify({ theme: "light", language: "de" })),
    )
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.reload()
    await expect(page.locator("html")).toHaveAttribute("lang", "de")
    await page.getByRole("button", { name: /^Tide Table/ }).click()
    await expect(page.locator(".read-chapter")).toContainText("channel 1?")
    const bar = page.locator(".pg-head")
    const edit = button(bar, "Szene bearbeiten")
    const commands = bar.locator(".pg-actions button")
    const count = await commands.count()
    expect(count).toBeGreaterThanOrEqual(31)
    await edit.focus()
    for (const width of [1280, 1024, 640, 390, 320, 1440]) {
      await page.setViewportSize({ width, height: 780 })
      await expect
        .poll(() =>
          bar.evaluate((el, count) => {
            const area = el.getBoundingClientRect()
            const title = el.querySelector("strong")!
            const row = el.querySelector<HTMLElement>(".pg-actions")!
            const scrolls = row.scrollWidth > row.clientWidth && getComputedStyle(row).overflowX === "auto"
            const controls = Array.from(el.querySelectorAll("button")).filter((b) => b.offsetWidth)
            return (
              el.scrollWidth <= el.clientWidth &&
              (innerWidth < 1280 || !scrolls) &&
              controls.length >= 8 &&
              controls.filter((b) => row.contains(b)).length === count &&
              title.clientWidth >= Math.min(108, title.scrollWidth) &&
              controls.every((b) => {
                const box = b.getBoundingClientRect()
                return (
                  box.width >= 26 &&
                  ((scrolls && row.contains(b)) || (box.left >= area.left && box.right <= area.right)) &&
                  box.top >= area.top &&
                  box.bottom <= area.bottom &&
                  b.scrollWidth <= b.clientWidth + 1
                )
              })
            )
          }, count),
        )
        .toBe(true)
      await expect(edit).toBeFocused()
      if (width <= 390) {
        const tools = page.locator(".pg-tools")
        await expect.poll(() => tools.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBeLessThanOrEqual(1)
        await capture(page, "toolbar-" + width)
      }
    }

    // Reach each command via Tab and check that neither scroll arrow covers the focused button.
    await page.setViewportSize({ width: 320, height: 780 })
    await button(bar, "Suchen und ersetzen").focus()
    for (let i = 0; i < count; i++) {
      await page.keyboard.press("Tab")
      const command = commands.nth(i)
      await expect(command).toBeFocused()
      await expect
        .poll(() =>
          command.evaluate((b) => {
            const box = b.getBoundingClientRect()
            return [box.left + 2, box.right - 2].every((x) =>
              b.contains(document.elementFromPoint(x, box.top + box.height / 2)),
            )
          }),
        )
        .toBe(true)
    }
    const last = button(bar, "Drehbuchreihenfolge")
    for (const width of [1440, 1024, 640, 390, 320, 1280]) {
      await page.setViewportSize({ width, height: 780 })
      await expect(last).toBeFocused()
      await expect(last).toBeInViewport({ ratio: 1 })
    }
  })

  test("a character or relationship opens its lines without losing a profile draft", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await page.getByRole("button", { name: /^Tide Table Paged script/ }).click()
    const reader = panel(page)
    const cast = box(page, "Characters")
    await button(reader, "Characters").click()
    const name = cast.getByLabel("Name", { exact: true })
    await expect(name).toHaveValue("Dan")
    await name.fill("Daniel")
    await cast.getByRole("tab", { name: "Appearances" }).click()
    await button(cast, "Read dialogue").click()
    await button(box(page, "Unsaved changes"), "Cancel").click()
    await cast.getByRole("tab", { name: "Profile", exact: true }).click()
    await expect(name).toHaveValue("Daniel")
    await name.fill("Dan")
    await cast.getByRole("tab", { name: "Appearances" }).click()
    await button(cast, "Read dialogue").click()
    await expect(reader.locator(".pagination")).toContainText("/ 49")
    await expect(reader.getByRole("option").nth(1)).toContainText("channel 3?")
    await button(reader, "Back").click()
    await button(reader, "Characters").click()
    await cast.getByRole("tab", { name: "Relationships" }).click()
    await button(cast, "Read conversation").click()
    await expect(reader.locator(".pagination")).toContainText("/ 96")
    await expect(reader.getByRole("option").nth(1)).toContainText("channel 2?")
    await button(reader, "Back").click()
    await expect(reader.getByRole("tab", { name: "Scenes", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    )
  })

  test("reviewers can inspect pickups without retrieving the cast or changing a take", async ({
    page,
    signIn,
  }) => {
    const requests: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) requests.push(req.postDataJSON().action)
    })
    await signIn(page, "reviewer")
    await expect(active(page)).toHaveCount(0)
    await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
    await panel(page).getByRole("tab", { name: "Script text" }).click()
    await button(panel(page), "Paragraph filters").click()
    await expect(button(filters(page), "Speaker")).toHaveCount(0)
    await pickVoice(page, "Pickup")
    await button(filters(page), "Show results").click()
    await expect(panel(page).getByRole("option")).toHaveCount(3)
    await expect(panel(page).locator(".pg-take-bar")).toContainText("Pickup")
    await expect(button(panel(page), "Recording status")).toHaveCount(0)
    await expect(button(panel(page), "Edit scene")).toHaveCount(0)
    expect(requests).not.toContain("scriptCharacters")
    expect(requests).not.toContain("saveParagraph")
  })

  test("a stale recording decision reloads the changed wording in the same queue", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    await begin(page)
    await pickVoice(page, "Pickup")
    await button(filters(page), "Show results").click()
    await button(panel(page), "Recording status").click()
    await pickVoice(page, "Recorded", true)
    const { origin } = new URL(page.url())
    const next = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: {
        username: users.editor.username,
        action: "saveParagraph",
        payload: {
          id: project.id,
          sceneId: project.scenes[0].id,
          lineId: project.scenes[0].blocks[2].id,
          revision: 1,
          position: 0,
          text: "The frequency changed.",
        },
      },
    })
    expect(next.status()).toBe(200)
    await button(recording(page), "Save changes").click()
    await expect(panel(page).getByRole("alert")).toContainText("The script changed")
    await button(panel(page), "Load latest").click()
    await expect(active(page)).toContainText("The frequency changed.")
    await expect(panel(page).getByRole("option")).toHaveCount(3)
    await expect(button(panel(page), "Recording status")).toContainText("Pickup")
    await expect(panel(page).locator(".pg-head")).toContainText("Revision 2")
  })

  test("record a pickup, advance the queue and flag new wording again", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await begin(page)
    await pickVoice(page, "Pickup")
    await button(filters(page), "Show results").click()
    const matches = panel(page).getByRole("option")
    await expect(matches).toHaveCount(3)
    await button(panel(page), "Recording status").click()
    await expect(recording(page)).toContainText("barely audible")
    await pickVoice(page, "Recorded", true)
    await capture(page, "recording-status")
    await button(recording(page), "Save changes").click()
    await expect(matches).toHaveCount(2)
    await expect(active(page)).toContainText("channel 2?")
    await button(panel(page), "Paragraph filters").click()
    await pickVoice(page, "Recorded")
    await button(filters(page), "Show results").click()
    await expect(active(page)).toContainText("channel 1?")
    await button(active(page), "Edit paragraph · 3").click()
    await correction(page).getByRole("textbox").fill("Can you hear the siren?")
    await button(correction(page), "Save changes").click()
    await expect(active(page)).toContainText("siren")
    await button(panel(page), "Back").click()
    await expect(active(page)).toContainText("channel 4?")
    await button(panel(page), "Paragraph filters").click()
    await pickVoice(page, "Pickup")
    await button(filters(page), "Show results").click()
    await expect(matches).toHaveCount(3)
    await expect(active(page)).toContainText("siren")
  })
})

test("switch both ways on the selected scene without duplicating the project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await save(page)
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const text = page.locator("#b-" + p.scenes[0].blocks[2].id)
  await expect(text).toHaveValue("Can you hear me on channel 1?")
  await button(page, "File").click()
  const expand = "Switch to paged script"
  await page.getByRole("menuitem", { name: expand }).click()
  const dialog = page.getByRole("dialog", { name: expand })
  await expect(dialog).toContainText("Revision 1 → 2")
  await expect(dialog).toContainText("History, comments, assignments and access stay with the project.")
  await expect(button(dialog, expand)).toBeEnabled()
  await capture(page, "switch")
  await button(dialog, expand).click()
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 2")
  await button(panel(page), "Follow the signal").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("channel 87?")
  const compact = "Switch to full editor"
  await button(panel(page), compact).click()
  const back = page.getByRole("dialog", { name: compact })
  await expect(back).toContainText("Revision 2 → 3")
  await button(back, compact).click()
  const last = page.locator("#b-" + p.scenes[86].blocks[2].id)
  await expect(last).toHaveValue("Can you hear me on channel 87?")
  await last.fill("Signal received.")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await expect(dialog).toContainText("Revision 4 → 5")
  await button(dialog, expand).click()
  await expect(panel(page).locator(".read-chapter")).toContainText("Signal received.")
  expect(actions.filter((v) => ["expandScript", "compactScript", "copyScript"].includes(v))).toEqual([
    "expandScript", "compactScript", "expandScript",
  ])
  await button(panel(page), "Projects").click()
  await expect(button(page, "Tide Table")).toHaveCount(1)
})

test("continue the unsaved boundary edit on the same project after reaching 8 MiB", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = script()
  const target = 8 * 1024 * 1024 - 12000
  const extra = Math.floor((target - Buffer.byteLength(JSON.stringify(seed))) / 3)
  for (const scene of seed.scenes.slice(1, 4)) scene.notes += "w".repeat(extra)
  const p = await save(page, seed)
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const text = page.locator("#b-" + p.scenes[0].blocks[2].id)
  const phrase = "Beyond the breakwater. " + "Still listening. ".repeat(1440)
  await text.fill(phrase)
  await page.keyboard.press("Control+s")
  const expand = "Switch to paged script"
  const alert = page.locator(".problem")
  await expect(button(alert, expand)).toBeVisible()
  await button(alert, expand).click()
  const dialog = page.getByRole("dialog", { name: expand })
  await button(dialog, "Cancel").click()
  await expect(text).toHaveValue(phrase)
  await text.focus()
  await text.evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(7, 17, "backward"))
  await button(alert, expand).click()
  await expect(dialog.getByRole("checkbox", { name: "Resume writing" })).toBeChecked()
  await button(dialog, expand).click()
  const continued = page.locator("#scene-write-" + p.scenes[0].blocks[2].id)
  await expect(continued).toBeFocused()
  await expect(continued).toHaveValue(phrase)
  expect(await continued.evaluate((a: HTMLTextAreaElement) => [a.selectionStart, a.selectionEnd, a.selectionDirection]))
    .toEqual([7, 17, "backward"])
  await page.keyboard.press("Control+z")
  await expect(continued).toHaveValue(p.scenes[0].blocks[2].text)
  await page.keyboard.press("Control+Shift+z")
  await expect(continued).toHaveValue(phrase)
  await page.keyboard.press("Escape")
  await expect(continued).toHaveCount(0)
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 2")
  await expect(panel(page).locator(".read-chapter")).toContainText("Beyond the breakwater.")
  const compact = "Switch to full editor"
  await button(panel(page), compact).click()
  const back = page.getByRole("dialog", { name: compact })
  await expect(back.getByRole("alert")).toContainText("Limit exceeded")
  await expect(button(back, compact)).toBeDisabled()
  await button(back, "Cancel").click()
  await page.reload()
  await button(page, "Tide Table").click()
  await expect(panel(page).locator(".read-chapter")).toContainText(phrase.trim())
})

test("inspect and restore a paragraph from before expansion without fetching the full document", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await save(page)
  const { origin } = new URL(page.url())
  const expanded = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action: "expandScript", payload: { id: p.id, revision: 1 }, username: users.editor.username },
  })
  expect(expanded.status()).toBe(200)
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const requests: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) requests.push(r.postDataJSON().action)
  })
  const paragraph = button(panel(page), "Edit paragraph · 3")
  await paragraph.click()
  const editor = correction(page)
  await editor.getByRole("textbox").fill("I have lost the signal.")
  await expect(button(editor, "Line history")).toBeDisabled()
  await button(editor, "Save changes").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("I have lost the signal.")
  await paragraph.click()
  await button(editor, "Line history").click()
  const history = page.getByRole("dialog", { name: "Line history", exact: true })
  const event = (n: number) =>
    history.locator(".rev-row").filter({ has: page.getByText("#" + n, { exact: true }) })
  await event(3).click()
  await button(history, "Inspect changes").click()
  const details = page.getByRole("dialog", { name: /Inspect changes/ })
  await expect(details.locator(".rev-delta")).toContainText("I have lost the signal.")
  await button(details, "Close").click()
  await event(1).click()
  await expect(history.locator(".rev-texts")).toContainText("Can you hear me on channel 1?")
  await capture(page, "paged-line-history")
  await button(history, "Restore wording").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("Can you hear me on channel 1?")
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 4")
  expect(requests.filter((a) => a === "scriptLineSnapshot")).toHaveLength(2)
  expect(requests).toContain("restoreScriptText")
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
})

for (const paged of [false, true]) {
  test((paged ? "paged" : "full") + " external comparison reveals both long filenames next to the selected take", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const { origin } = new URL(page.url())
    const sound = wave()
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action: "putAsset", payload: { mime: "audio/wav", base64: sound } },
    })
    expect(response.status()).toBe(200)
    const recording = await response.json()
    const seed = script()
    const prefix = "VoiceOver_".repeat(10)
    const localName = prefix + "local.wav"
    seed.assets = Array.from({ length: 10 }, (_, i) => ({
      ...recording, id: "take-" + i, name: prefix + i + ".wav", description: "",
    }))
    const saved = await save(page, seed)
    if (paged) {
      const expand = await page.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: { username: users.editor.username, action: "expandScript", payload: { id: saved.id, revision: 1 } },
      })
      expect(expand.ok()).toBe(true)
    }
    await button(page, "Refresh projects").click()
    await button(page, saved.title).click()
    if (!paged) await page.locator(".workbench-bar").getByRole("tab", { name: "Assets", exact: true }).click()
    await button(page, "Check external files").click()
    const dialog = page.getByRole("dialog", { name: "Check external files", exact: true })
    await expect(button(dialog, "Choose files")).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 740 })
    await dialog.locator('input[type="file"]').first().setInputFiles({
      name: localName, mimeType: "audio/wav", buffer: Buffer.from(sound, "base64"),
    })
    const row = dialog.locator(".mc-item").nth(7)
    await expect(row).toContainText(localName)
    await row.evaluate((el) => el.scrollIntoView({ block: "end" }))
    await row.press("Enter")
    await expect(row).toHaveAttribute("aria-pressed", "true")
    const player = dialog.locator(".mc-preview")
    await expect(player.getByRole("button", { name: "Close", exact: true })).toBeVisible()
    await expect(player.locator("audio")).toHaveAccessibleName(prefix + "7.wav")
    await expect(player).toBeInViewport({ ratio: 0.95 })
    const geometry = await row.evaluate((el) => {
      const fields = [...el.querySelectorAll("small, bdi")]
      const box = el.getBoundingClientRect()
      const next = el.nextElementSibling!.getBoundingClientRect()
      return {
        clipped: fields.filter((field) => field.scrollWidth > field.clientWidth + 1).length,
        distance: next.top - box.bottom,
      }
    })
    expect(geometry.clipped).toBe(0)
    expect(geometry.distance).toBeGreaterThanOrEqual(-1)
    expect(geometry.distance).toBeLessThanOrEqual(12)
    await button(player, "Close").press("Enter")
    await expect(player).toHaveCount(0)
    await expect(row).toBeFocused()
    await expect(row).toHaveAttribute("aria-pressed", "false")
  })
}

async function holdFileRead(page: Page) {
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = read
      const data = await read.call(this)
      await new Promise<void>((resolve) => {
        window.addEventListener("finishRead", () => resolve(), { once: true })
        document.body.dataset.readPending = "yes"
      })
      delete document.body.dataset.readPending
      return data
    }
  })
}

test("autosave leaves an external file comparison running in the full editor", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "putAsset", payload: { mime: "image/png", base64: png } },
  })
  expect(response.status()).toBe(200)
  const project = script()
  project.assets = [{ ...await response.json(), id: "pier", name: "Pier.png", description: "" }]
  const saved = await save(page, project)
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action === "saveScenes") await held
    await route.continue()
  })
  try {
    const pending = page.waitForRequest((req) => req.url().endsWith("/api/call") && req.postDataJSON().action === "saveScenes")
    await page.locator("#b-" + saved.scenes[0].blocks[2].id).fill("Are you still there?")
    await pending
    await page.locator(".workbench-bar").getByRole("tab", { name: "Assets", exact: true }).click()
    await button(page, "Check external files").click()
    const dialog = page.getByRole("dialog", { name: "Check external files", exact: true })
    await holdFileRead(page)
    const input = dialog.locator('input[type="file"]').first()
    await input.setInputFiles({ name: "Pier.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
    await expect(page.locator("body")).toHaveAttribute("data-read-pending", "yes")
    release()
    await expect(page.locator(".save-state")).toHaveText("Saved")
    await page.evaluate(() => window.dispatchEvent(new Event("finishRead")))
    await expect(dialog.locator(".mc-total")).toContainText("Matched assets · 1 / 1")
    await expect(button(dialog, "Choose files")).toBeEnabled()
    await expect(input).toHaveValue("")
  } finally {
    release()
  }
})

test("verify external files in both editors without uploading or changing the project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const file = await command("putAsset", { mime: "image/png", base64: png })
  const seed = script()
  seed.assets = Array.from({ length: 540 }, (_, i) => ({
    ...file, name: "Pier " + i + ".png", id: "pic" + i, description: "",
  }))
  const saved = await save(page, seed)
  await command("expandScript", { id: saved.id, revision: 1 })
  const actions: string[] = []
  const localName = "Unpublished light reference.png"
  const outgoing: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
    if (r.postData()?.includes(localName)) outgoing.push(r.url())
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const title = "Check external files"
  const dialog = page.getByRole("dialog", { name: title, exact: true })
  async function compare() {
    await button(page, title).click()
    const choose = button(dialog, "Choose files")
    await expect(choose).toBeEnabled()
    // Hold a local read past cancellation. Selecting the same file immediately
    // must work, and the previous read must never publish over the new scan.
    const input = dialog.locator('input[type="file"]').first()
    await holdFileRead(page)
    const selection = { name: localName, mimeType: "image/png", buffer: Buffer.from(png, "base64") }
    await input.setInputFiles(selection)
    await expect(page.locator("body")).toHaveAttribute("data-read-pending", "yes")
    await button(dialog, "Cancel").click()
    await expect(input).toHaveValue("")
    const chooser = page.waitForEvent("filechooser")
    await choose.click()
    await (await chooser).setFiles(selection)
    const total = dialog.locator(".mc-total")
    await expect(total).toContainText("Matched assets · 540 / 540")
    await expect(input).toHaveValue("")
    await expect(total).toContainText("Selected files · 1")
    await expect(total).toContainText("Several project assets match the same file.")
    await dialog.getByRole("textbox", { name: "Filter" }).fill("Pier 539")
    const row = dialog.locator(".mc-item")
    await expect(row).toHaveCount(1)
    await expect(row).toContainText("Different name")
    await expect(row).toContainText(localName)
    await capture(page, "external-files")
    const second = page.waitForEvent("filechooser")
    await choose.click()
    await (await second).setFiles({ name: "Pier 0.png", mimeType: "image/png", buffer: Buffer.alloc(file.bytes) })
    await expect(row.first()).toContainText("Different content")
    await expect(row.nth(1)).toContainText("Not in selection")
    await expect(total).toContainText("Matched assets · 0 / 540")
    await page.evaluate(() => window.dispatchEvent(new Event("finishRead")))
    await expect(page.locator("body")).not.toHaveAttribute("data-read-pending", "yes")
    await expect(total).toContainText("Matched assets · 0 / 540")
    await expect(total).not.toContainText("Several project assets match the same file.")
    // Pause while the first group is reading. A later exact name must
    // still win when the remaining files have been inspected.
    await holdFileRead(page)
    const copies = Array.from({ length: 35 }, (_, i) => ({ ...selection, name: "Voice " + i + ".png" }))
    copies[34].name = "Pier 0.png"
    await input.setInputFiles(copies)
    await expect(page.locator("body")).toHaveAttribute("data-read-pending", "yes")
    await button(dialog, "Pause").click()
    await page.evaluate(() => window.dispatchEvent(new Event("finishRead")))
    const bar = dialog.getByRole("progressbar", { name: title })
    await expect(bar).toHaveAttribute("aria-valuenow", "16")
    await expect(bar).toHaveAttribute("aria-valuemax", "35")
    await expect(bar).toHaveAttribute("aria-valuetext", "16 / 35")
    await expect(bar).toHaveAccessibleName("Check external files · Paused")
    await expect(bar).toContainText("Paused")
    await expect(total).toHaveCount(0)
    await button(dialog, "Continue").click()
    await expect(total).toContainText("Selected files · 35")
    await expect(total).toContainText("Matched assets · 540 / 540")
    await expect(row.first()).toContainText("Identical content")
    await expect(input).toHaveValue("")
    expect(outgoing).toEqual([])
    expect(actions).not.toContain("putAsset")
    await button(dialog, "Close").click()
  }
  await compare()
  expect(actions).not.toContain("getAsset")
  expect(actions.filter((action) => action === "scriptMediaPage")).toHaveLength(3)
  const compact = "Switch to full editor"
  await button(panel(page), compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Assets", exact: true }).click()
  actions.length = 0
  await compare()
  const entries = await command("list", {})
  expect(entries).toHaveLength(1)
  expect(entries[0].revision).toBe(3)
})

test("recover both switches after lost responses without creating another revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const original = await save(page)
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  const text = page.locator("#b-" + original.scenes[0].blocks[2].id)
  await expect(text).toHaveValue("Can you hear me on channel 1?")
  const sent: Record<string, string[]> = { expandScript: [], compactScript: [] }
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    const received = sent[action]
    if (!received) return route.continue()
    received.push(payload.requestId)
    if (received.length === 1) {
      // Always commit before interrupting the transport.
      const saved = await route.fetch()
      expect(saved.status()).toBe(200)
      expect((await saved.json()).revision).toBe(action === "expandScript" ? 2 : 3)
      return route.abort()
    }
    if (action === "compactScript" && received.length === 2) return route.abort()
    await route.continue()
  })
  await button(page, "File").click()
  const expand = "Switch to paged script"
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 2")
  await button(panel(page), "Follow the signal").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("channel 87?")
  const compact = "Switch to full editor"
  await button(panel(page), compact).click()
  const dialog = page.getByRole("dialog", { name: compact })
  await button(dialog, compact).click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  await button(dialog, compact).click()
  const last = page.locator("#b-" + original.scenes[86].blocks[2].id)
  await expect(last).toHaveValue("Can you hear me on channel 87?")
  expect(sent.expandScript).toHaveLength(2)
  expect(sent.compactScript).toHaveLength(3)
  for (const ids of Object.values(sent)) {
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(new Set(ids).size).toBe(1)
  }
  expect(sent.expandScript[0]).not.toEqual(sent.compactScript[0])
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "history", payload: { id: original.id } },
  })
  expect((await response.json()).map((r: { revision: number }) => r.revision)).toEqual([3, 2, 1])
})

test("browse, compare, checkpoint and restore an oversized script on the original timeline", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = await save(page)
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const id = seed.id
  for (const scene of seed.scenes.slice(1, 4)) scene.notes = "Fog at the lighthouse. ".repeat(126000)
  expect(Buffer.byteLength(JSON.stringify(seed))).toBeGreaterThan(8 * 1024 * 1024)
  await command("expandScript", { id, revision: 1, project: seed })
  await command("saveParagraph", {
    id, revision: 2, position: 86, sceneId: seed.scenes[86].id, lineId: seed.scenes[86].blocks[2].id,
    text: "The west channel is closed.",
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 3")
  await button(panel(page), "Follow the signal").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("The west channel is closed.")
  const calls: string[] = []
  const sizes: number[] = []
  page.on("response", async (response) => {
    if (!response.url().endsWith("/api/call")) return
    const action = response.request().postDataJSON().action
    calls.push(action)
    if (action === "scriptRevisionPage" || action === "scriptRevisionScene") {
      sizes.push((await response.body()).length)
    }
  })
  const history = page.getByRole("dialog", { name: "Version history", exact: true })
  const timeline = (n: number) => history.locator(".rev-row").filter({ has: page.getByText("#" + n, { exact: true }) })
  const show = () => button(panel(page), "Version history").click()
  const revision = (n: number) => expect(panel(page).locator(".pg-head")).toContainText("Revision " + n)
  await show()
  await expect(history.locator(".rev-scene-label")).toHaveCount(1)
  await expect(history.locator(".rev-scene-label")).toContainText("Signal Hill")
  await expect(history.locator(".impact")).toContainText("The west channel is closed.")
  await expect(history.locator(".impact")).toContainText("Can you hear me on channel 87?")
  await capture(page, "revision-diff")
  await button(history, "Line history").click()
  const line = page.getByRole("dialog", { name: "Line history", exact: true })
  await expect(line).toContainText("The west channel is closed.")
  await expect(line).toContainText("Can you hear me on channel 87?")
  await button(line, "Back").first().click()
  await timeline(2).click()
  await button(history, "Name this version").click()
  const form = page.getByRole("dialog", { name: /Name this version/ })
  await form.getByLabel("Checkpoint name").fill("Radio pickup")
  await button(form, "Create checkpoint").click()
  await expect(history.locator(".rev-stamp")).toContainText("Radio pickup")
  await history.locator(".rev-modes button").last().click()
  await expect(history.locator(".rev-scene-label")).toHaveCount(40)
  await button(history.locator(".rev-scene-tools"), "Next page of scenes").click()
  await expect(history.locator(".rev-scene-tools")).toContainText("41–80 / 97")
  await history.getByLabel("Find a scene, heading or number").fill("Signal Hill")
  await expect(history.locator(".rev-preview")).toContainText("Can you hear me on channel 87?")
  await expect(history.locator(".rev-paragraph b")).toHaveCount(1)
  await capture(page, "revision-read")
  const receipts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "restoreScriptRevision") return route.continue()
    receipts.push(payload.requestId)
    if (receipts.length > 1) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    return route.abort()
  })
  await button(history, "Restore").click()
  await revision(4)
  await expect(panel(page).locator(".read-chapter")).toContainText("Can you hear me on channel 87?")
  expect(receipts).toHaveLength(2)
  expect(receipts[1]).toEqual(receipts[0])
  await show()
  await timeline(3).click()
  await expect(history.locator(".impact")).toContainText("The west channel is closed.")
  await button(history, "Restore").click()
  await revision(5)
  expect(receipts[2]).not.toEqual(receipts[0])
  await expect(panel(page).locator(".read-chapter")).toContainText("The west channel is closed.")
  const rows = await command("history", { id })
  expect(rows).toHaveLength(5)
  expect(rows[0]).toMatchObject({ operation: "restore", sourceRevision: 3 })
  expect(rows[1]).toMatchObject({ operation: "restore", sourceRevision: 2 })
  expect(rows[3].checkpoint.name).toBe("Radio pickup")
  expect(receipts).toHaveLength(3)
  expect(calls).not.toContain("get")
  expect(calls).not.toContain("copyScript")
  expect(sizes.length).toBeGreaterThan(3)
  expect(Math.max(...sizes)).toBeLessThan(100_000)
})

test("restore wording from a checkpoint across a format boundary and reopen the affected scene", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const draft = await save(page)
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status()).toBe(200)
  }
  await command("expandScript", { id: draft.id, revision: 1 })
  await command("checkpointCreate", { id: draft.id, revision: 2, name: "First reading", note: "", color: "blue" })
  await command("saveParagraph", {
    id: draft.id, revision: 2, position: 86, sceneId: draft.scenes[86].id, lineId: draft.scenes[86].blocks[2].id,
    text: "Wrong frequency.",
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  await button(panel(page), "Version history").click()
  const history = page.getByRole("dialog", { name: "Version history", exact: true })
  await button(history, "Line history").click()
  const line = page.getByRole("dialog", { name: "Line history", exact: true })
  await expect(line.locator(".rev-texts")).toContainText("Wrong frequency.")
  await expect(line.locator(".rev-texts")).toContainText("Can you hear me on channel 87?")
  await button(line, "Restore wording").click()
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 4")
  await expect(panel(page).locator(".read-chapter")).toContainText("Can you hear me on channel 87?")
  await expect(panel(page).locator(".read-chapter")).not.toContainText("Wrong frequency.")
})

test("restore an oversized version from the full editor after the script shrinks", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const draft = await save(page)
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const id = draft.id
  for (const scene of draft.scenes.slice(1, 4)) scene.notes = "An uncharted sandbar. ".repeat(134000)
  draft.scenes[0].blocks[2].text = "The ferry is on the shoal."
  expect(Buffer.byteLength(JSON.stringify(draft))).toBeGreaterThan(8 * 1024 * 1024)
  await command("expandScript", { id, revision: 1, project: draft })
  await command("restoreScriptRevision", { id, revision: 2, fromRevision: 1 })
  await command("compactScript", { id, revision: 3 })
  await button(page, "Refresh projects").click()
  await button(page, "Settings").click()
  const settings = page.getByRole("dialog")
  await settings.getByRole("button", { name: /Dark/ }).click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(settings, "Close").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await button(page, "Tide Table").click()
  await expect(page.locator("#b-" + draft.scenes[0].blocks[2].id)).toHaveValue("Can you hear me on channel 1?")
  await button(page, "Version history").click()
  const history = page.getByRole("dialog", { name: "Version history", exact: true })
  const row = (n: number) => history.locator(".rev-row").filter({ has: page.getByText("#" + n, { exact: true }) })
  await row(2).click()
  await expect(history.locator(".impact")).toContainText("The ferry is on the shoal.")
  await expect(history.locator(".rev-foot")).toContainText("Switch to paged script")
  await row(3).click()
  await expect(history.locator(".rev-foot")).toBeVisible()
  await expect(history.locator(".rev-foot")).not.toContainText("Switch to paged script")
  await row(2).click()
  await expect(history.locator(".impact")).toContainText("The ferry is on the shoal.")
  await capture(page, "revision-reopen")
  const search = history.locator(".rev-scene-tools input")
  await search.focus()
  await page.setViewportSize({ width: 390, height: 740 })
  await expect(search).toBeFocused()
  await expect(search).toBeInViewport({ ratio: 1 })
  await expect(button(history, "Restore")).toBeInViewport({ ratio: 1 })
  await expect.poll(() => history.locator(".rev-content").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await capture(page, "revision-narrow")
  await button(history, "Restore").click()
  await page.setViewportSize({ width: 1440, height: 960 })
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 5")
  await expect(panel(page).locator(".read-chapter")).toContainText("The ferry is on the shoal.")
  const rows = await command("history", { id })
  expect(rows).toHaveLength(5)
  expect(rows[0]).toMatchObject({ operation: "restore", sourceRevision: 2 })
  expect(await command("list", {})).toMatchObject([{ id, paged: true, revision: 5 }])
})

test("find media by its uses, inspect late cues and jump to their exact lines without loading the script", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const wav = Buffer.alloc(16044)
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
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let i = 0; i < 8000; i++) {
    const level = Math.sin(i / 8000 * Math.PI) * (0.25 + 0.6 * Math.abs(Math.sin(i / 220)))
    wav.writeInt16LE(Math.round(24000 * Math.sin(i / 4) * level), 44 + 2 * i)
  }
  const audio = await command("putAsset", { mime: "audio/wav", base64: wav.toString("base64") })
  const image = await command("putAsset", {
    mime: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  })
  const seed = script()
  seed.assets = [
    { ...audio, id: "take", name: "take_813.wav", description: "Radio check · alternate read" },
    ...Array.from({ length: 42 }, (_, i) => ({ ...image, name: "Study " + i + ".png", id: "pic" + i, description: "" })),
  ]
  seed.characters.push({
    id: "lead", name: "Rosa", description: "Station chief", color: "#84cebe",
    profile: { portrait: "pic41", assetIds: ["pic41"] },
  })
  for (const scene of seed.scenes) scene.blocks[2].timing = { audioId: "take", durationMs: 980 }
  seed.scenes[86].blocks[2].text = "The café is on fire!"
  const saved = await save(page, seed)
  await command("expandScript", { id: saved.id, revision: 1 })
  const actions: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) actions.push(req.postDataJSON().action)
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  await button(panel(page), "Assets").click()
  const modal = page.getByRole("dialog", { name: "Assets", exact: true })
  const library = modal.locator(".media-index")
  const info = modal.locator(".media-info")
  const query = library.getByRole("textbox")
  const files = library.locator(".ar-file")
  const usage = info.locator(".ar-open")
  await expect(files).toHaveCount(40)
  await expect(files.first()).toContainText("Dan")
  await expect(info.getByRole("heading")).toContainText("97")
  await expect(usage).toHaveCount(40)
  await expect(modal.locator(".ar-sound")).toContainText("8 kHz")
  const slider = modal.getByRole("slider", { name: "Audio position" })
  await expect(slider).toHaveValue("0")
  const player = modal.locator("audio")
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => !!el.error || el.readyState > 0)).toBe(true)
  const missingDecoder = await player.evaluate((el: HTMLAudioElement) => !!el.error)
  if (missingDecoder) {
    // The Windows WebKit port has no media backend. It must still provide
    // accurate time inspection and a visible playback error.
    expect([browserName, process.platform]).toEqual(["webkit", "win32"])
    await expect(player).toBeHidden()
    await expect(modal.getByText("Playback unavailable on this device")).toBeVisible()
  }
  await slider.press("End")
  await expect(modal.locator(".ar-clock")).toHaveText("00:01.000 / 00:01.000")
  if (!missingDecoder) await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(1)
  await slider.press("Home")
  await expect(modal.locator(".ar-clock")).toHaveText("00:00.000 / 00:01.000")
  if (!missingDecoder) await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBe(0)
  async function checkRecording(root: ReturnType<typeof panel>) {
    await button(root, "Check external files").click()
    const files = page.getByRole("dialog", { name: "Check external files", exact: true })
    await files.getByRole("textbox", { name: "Filter" }).fill("Fog Bank")
    const row = files.locator(".mc-item")
    await expect(row).toHaveCount(1)
    await expect(row).toContainText("Dan")
    await expect(row).toContainText("Can you hear me on channel 1?")
    await expect(row).toContainText("take_813.wav")
    const choose = page.waitForEvent("filechooser")
    await button(files, "Choose files").click()
    await (await choose).setFiles({ name: "test.wav", mimeType: "audio/wav", buffer: wav })
    await expect(files.locator(".mc-total")).toContainText("Matched assets · 1 / 43")
    await expect(row.first()).toContainText("Different name")
    await capture(page, "audio-check")
    await button(files, "Close").click()
  }
  await capture(page, "catalog")
  await info.locator(".sk-page button").last().click()
  await expect(usage.first()).toContainText("channel 41?")
  await button(library, "Next page of matches").click()
  await expect(files).toHaveCount(3)
  await query.fill("Rosa")
  await expect(files).toHaveCount(1)
  await expect(files).toContainText("Study 41")
  await expect(usage).toHaveCount(1)
  await expect(usage).toContainText("Rosa")
  await expect(modal.locator(".media-preview img")).toHaveJSProperty("naturalWidth", 1)
  await capture(page, "portrait")
  expect(actions).not.toContain("scriptMediaPage")
  await checkRecording(modal)
  await expect(query).toHaveValue("Rosa")
  await usage.click()
  await expect(modal).toBeHidden()
  const cast = page.getByRole("dialog", { name: "Characters", exact: true })
  await expect(cast).toContainText("Station chief")
  await button(cast.locator("header"), "Close").click()
  await button(panel(page), "Assets").click()
  await query.fill("CAFE\u0301")
  await expect(files).toHaveCount(1)
  await expect(files).toContainText("Signal Hill")
  await expect(usage).toHaveCount(1)
  await expect(usage).toContainText("The café is on fire!")
  await capture(page, "catalog-hit")
  await page.setViewportSize({ width: 390, height: 740 })
  await files.press("Enter")
  const backToFiles = button(modal, "Back")
  await expect(backToFiles).toBeFocused()
  await backToFiles.press("Enter")
  await expect(files).toBeFocused()
  await files.press("Enter")
  await expect(backToFiles).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()
  await expect(button(panel(page), "Assets")).toBeFocused()
  await button(panel(page), "Assets").press("Enter")
  await expect(backToFiles).toBeVisible()
  await expect(usage).toContainText("The café is on fire!")
  await backToFiles.click()
  await expect(query).toHaveValue("CAFE\u0301")
  await expect(files).toHaveCount(1)
  await expect(files).toContainText("Signal Hill")
  await files.click()
  await expect(usage).toBeInViewport()
  await capture(page, "asset-mobile")
  await usage.click()
  await expect(panel(page).locator('[data-current-line="true"]')).toContainText("The café is on fire!")
  await page.setViewportSize({ width: 1440, height: 960 })
  await button(panel(page), "Back").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("channel 1?")
  expect(actions).toContain("scriptAssets")
  expect(actions.filter((s) => s === "scriptMediaPage")).toHaveLength(1)
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("save")
  const compact = "Switch to full editor"
  await button(panel(page), compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Assets", exact: true }).click()
  const full = page.locator(".media-workbench")
  await full.locator(".media-index input").fill("CAFE\u0301")
  await expect(full.locator(".ar-file")).toHaveCount(1)
  await expect(full.locator(".ar-file")).toContainText("Signal Hill")
  await expect(full.locator(".ar-total")).toHaveText("97")
  await expect(full.locator(".ar-open")).toHaveCount(1)
  await full.locator(".ar-file").click()
  await expect(full.locator(".ar-open")).toHaveCount(1)
  await expect(full.locator(".ar-open")).toContainText("The café is on fire!")
  await expect(full.locator(".ar-clock")).toHaveText("00:00.000 / 00:01.000")
  await checkRecording(full)
  expect(actions.filter((s) => s === "scriptMediaPage")).toHaveLength(1)
  expect(actions).not.toContain("putAsset")
  expect(await command("list", {})).toMatchObject([{ id: saved.id, revision: 3 }])
})

test("edit media details in place, recover a lost reply and reject a stale save", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  async function command(action: string, payload: object) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const image = await command("putAsset", {
    mime: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  })
  const seed = script()
  const description = "Lighting at the edge of frame. ".repeat(120) + "Keep this ending."
  seed.assets = [
    { ...image, id: "original", name: "Study.png", description },
    { ...image, id: "other", name: "Alias.png", description: "" },
  ]
  seed.scenes[86].assetIds = ["original"]
  const { id } = await command("createPagedScript", { project: seed })
  const sent: string[] = []
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "saveScriptAsset") {
      sent.push(payload.requestId)
      if (sent.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        expect((await response.json()).revision).toBe(2)
        return route.abort()
      }
    }
    await route.continue()
  })
  await button(page, "Refresh projects").click()
  await button(page, "Tide Table").click()
  await button(panel(page), "Follow the signal").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("channel 87?")
  await button(panel(page), "Assets").click()
  const modal = page.getByRole("dialog", { name: "Assets", exact: true })
  const bar = modal.locator(".pg-media-bar")
  const files = modal.locator(".media-index")
  await files.getByRole("textbox").fill("Study.png")
  await expect(files.locator(".ar-file")).toHaveCount(1)
  await button(modal, "Edit · Study.png").click()
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
  const details = dialog("Inspector")
  const name = details.getByRole("textbox", { name: "Name" })
  const note = details.getByRole("textbox", { name: "Description" })
  await expect(note).toHaveValue(description)
  await name.fill("Evening.png")
  await button(details, "Cancel").click()
  const confirm = page.locator(".modal__dialog").last()
  await button(confirm, "Cancel").click()
  await expect(name).toHaveValue("Evening.png")
  await note.fill(description + " Sunset.")
  await capture(page, "edit-asset")
  await button(details, "Save").click()
  await expect(bar).toContainText("Revision 2")
  await expect(files.locator(".ar-file")).toHaveCount(0)
  await expect(modal.locator(".media-stage")).toContainText("Evening.png")
  await expect(modal.locator(".ar-open")).toContainText("Signal Hill")
  expect(sent).toHaveLength(2)
  expect(sent[1]).toBe(sent[0])
  expect(sent[0]).toMatch(/^[0-9a-f-]{36}$/)
  const readAsset = (revision: number) => command("scriptAsset", { id, revision, assetId: "original" })
  expect(await readAsset(2)).toEqual({ name: "Evening.png", description: description + " Sunset." })
  await button(modal, "Undo").click()
  await button(dialog("Undo"), "Undo").click()
  await expect(bar).toContainText("Revision 3")
  await expect(files.locator(".ar-file")).toHaveCount(1)
  expect(await readAsset(3)).toEqual({ name: "Study.png", description })
  await button(modal, "Redo").click()
  await button(dialog("Redo"), "Redo").click()
  await expect(bar).toContainText("Revision 4")
  await button(modal, "Close").click()
  await expect(panel(page).locator(".read-chapter")).toContainText("channel 87?")
  await expect(panel(page).locator(".pg-head")).toContainText("Revision 4")
  await button(panel(page), "Assets").click()
  await expect(files.getByRole("textbox")).toHaveValue("Study.png")
  await expect(files.locator(".ar-file")).toHaveCount(0)
  await expect(modal.locator(".media-stage")).toContainText("Evening.png")
  await button(modal, "Edit · Evening.png").click()
  await expect(name).toHaveValue("Evening.png")
  await name.fill("Late change.png")
  await command("saveScriptAsset", { id, revision: 4, assetId: "original", name: "Team.png", description })
  await button(details, "Save").click()
  await expect(details.getByRole("alert")).toBeVisible()
  await expect(name).toHaveValue("Late change.png")
  expect(await readAsset(5)).toEqual({ name: "Team.png", description })
  expect(await command("scriptAsset", { id, revision: 5, assetId: "other" })).toEqual({ name: "Alias.png", description: "" })
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("save")
  expect(actions).not.toContain("putAsset")
})
