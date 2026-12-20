import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeProject, type Character } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1440, height: 900 },
})

async function call(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function start(page: Page, extra = 0) {
  page.on("pageerror", (e) => {
    throw e
  })
  const project = makeProject("Platform Four", "Arrival")
  project.characters = [
    ["Mira Lane", "Engineer", "Lee"],
    ["Fin Moss", "Guard", ""],
    ["Rowan Gold", "Porter", ""],
    ...Array.from({ length: extra }, (_, n) => ["Passenger " + n, "Crowd", ""]),
  ].map(([name, role, actor], i) => ({
    id: "c" + i,
    name,
    description: "",
    color: "#bcaaff",
    profile: { actor, role, notes: "Confidential direction" },
  }))
  const scene = project.scenes[0]
  scene.blocks = [
    { id: "opening", kind: "dialogue", text: "One last chance.", speaker: "c0", meta: { voice: "pickup" } },
    { id: "reply", kind: "dialogue", text: "No.", speaker: "c1", meta: { listener: "c2" } },
  ]
  project.storylines = [
    {
      id: "rail",
      title: "Departure",
      color: "#334455",
      status: "draft",
      summary: "",
      beats: [{ id: "platform", title: "Board", description: "", sceneId: scene.id, status: "draft" }],
    },
  ]
  const { id } = await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page.locator(".pg-head"), "Characters").click()
  const profile = page.locator(".sk-catalog")
  await button(profile, "Character table").click()
  const grid = page.locator(".cw-desk")
  await expect(button(grid, "Mira Lane · Voice actor")).toHaveText("Lee")
  const bar = page.locator(".sk-table-tools")
  const editor = grid.getByRole("textbox", { name: "Edit cell" })
  const modal = page.getByRole("dialog").last()
  const read = async (revision: number) =>
    (await call(page, "scriptCastTable", { id, revision, offset: 0 })).rows
  return { id, scene, grid, editor, bar, profile, modal, read }
}

test("edit a paged profile, retry a lost receipt and undo a scoped casting batch", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const writes: object[] = []
  const offsets: number[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptCastTable") offsets.push(payload.offset)
    if (action === "applyScriptCast") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { id, scene, grid, editor, bar, profile, modal, read } = await start(page, 520)
  expect(offsets).toEqual([0, 512])
  await button(grid, "Mira Lane · Voice actor").click()
  await editor.fill("Sam Vale")
  await editor.press("Control+s")
  await expect(bar.getByRole("status").filter({ hasText: "Revision" })).toHaveText("Revision 2")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({ cells: [{ id: "c0", column: "actor", value: "Sam Vale" }] })
  expect(JSON.stringify(writes)).not.toContain("Confidential")
  await button(grid, "Storylines").click()
  await page.getByRole("menuitem", { name: "Departure" }).click()
  await expect(grid.locator(".cw-person")).toHaveCount(3)
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/cast-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await button(grid, "Fill column · 3").click()
  await modal.getByRole("textbox", { name: "Value" }).fill("Studio A")
  await button(modal, "Compare changes").click()
  await expect(modal.locator(".cw-proposal")).toHaveCount(2)
  await modal.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  await button(modal, "Apply selected edits · 2").click()
  await expect(button(grid, "Fin Moss · Voice actor")).toHaveText("Studio A")
  const after = await read(3)
  expect(after.slice(0, 4).map((c: Character) => c.profile?.actor)).toEqual([
    "Sam Vale",
    "Studio A",
    "Studio A",
    "",
  ])
  await button(grid, "Undo").click()
  await expect(button(grid, "Fin Moss · Voice actor")).toHaveText("—")
  expect((await read(4))[0].profile.actor).toBe("Sam Vale")
  await button(grid, "Back").click()
  await expect(grid).toHaveCount(0)
  await profile.getByRole("tab", { name: "Voice", exact: true }).click()
  await expect(profile.getByRole("textbox", { name: "Voice actor", exact: true })).toHaveValue("Sam Vale")
  const restored = await call(page, "scriptScene", { id, revision: 4, position: 0, sceneId: scene.id })
  expect(restored.scene.blocks).toEqual(scene.blocks)
})

test("paged production views, spreadsheet paste and Excel return share the current revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { grid, modal, read, profile } = await start(page)
  await button(grid, "Views").click()
  await modal.locator(".dv-row").filter({ hasText: "Roles with pickups" }).click()
  await expect(grid.locator("[data-measure='count:pickup']")).toHaveText(["1"])
  await button(grid, "Save as new view").click()
  await modal.getByLabel("Name", { exact: true }).fill("Studio pickups")
  await button(modal, "Save").click()
  await expect(button(grid, "Views · Studio pickups")).toBeVisible()
  await button(grid, "Export · 1").click()
  const [workbook] = await Promise.all([
    page.waitForEvent("download"),
    button(modal, "Export workbook").click(),
  ])
  const path = await workbook.path()
  expect((await readFile(path)).subarray(0, 2).toString()).toBe("PK")
  await button(grid, "Paste cells").click()
  await modal.getByRole("textbox", { name: "Cells from a spreadsheet" }).fill("Ari Wood\tMee-ra")
  await button(modal, "Compare changes").click()
  await modal.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  await button(modal, "Apply selected edits · 2").click()
  await expect(button(grid, "Mira Lane · Voice actor")).toHaveText("Ari Wood")
  await button(grid, "Import XLSX").click()
  await modal.locator("input[type=file]").setInputFiles(path)
  await button(modal, "Compare changes").click()
  await expect(modal).toContainText("No proposed changes")
  await button(modal, "Close").click()
  const rows = await read(2)
  expect(rows[0].profile).toMatchObject({
    actor: "Ari Wood",
    pronunciation: "Mee-ra",
    notes: "Confidential direction",
  })
  await grid.locator(".cw-person").first().click()
  await expect(grid).toHaveCount(0)
  await button(profile, "Character table").click()
  await expect(button(grid, "Views · Studio pickups")).toBeVisible()
  await expect(grid.locator(".cw-person")).toHaveCount(1)
})

test("keep unsaved paged cells recoverable on a competing revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { id, grid, editor, bar, modal, read } = await start(page)
  await button(grid, "Fin Moss · Voice actor").click()
  await editor.fill("Avery Reed")
  await editor.press("Enter")
  await button(bar, "Undo").click()
  await expect(button(grid, "Fin Moss · Voice actor")).toHaveText("—")
  await button(bar, "Redo").click()
  await button(grid, "Back").click()
  await expect(button(modal, "Discard")).toBeVisible()
  await button(modal, "Cancel").click()
  await call(page, "applyScriptCast", {
    id,
    revision: 1,
    cells: [{ id: "c1", column: "actor", value: "Rae" }],
  })
  await button(bar, "Save").click()
  await expect(page.locator(".sk-table").getByRole("alert")).toContainText("The project changed")
  await button(page.locator(".sk-table"), "Copy changes").click()
  const text = await modal.locator("textarea").inputValue()
  expect(JSON.parse(text)).toEqual({
    id,
    revision: 1,
    cells: [{ id: "c1", column: "actor", value: "Avery Reed" }],
  })
  expect((await read(2))[1].profile.actor).toBe("Rae")
})

test("the paged character table keeps search, saving and profile navigation reachable on narrow screens", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { grid, bar, profile } = await start(page)
  for (const width of [812, 390, 320]) {
    await page.setViewportSize({ width, height: 790 })
    await expect
      .poll(() =>
        grid.evaluate((d) => {
          const area = d.querySelector(".world-search")!
          const icon = area.querySelector("svg")!.getBoundingClientRect()
          const input = area.querySelector("input")!.getBoundingClientRect()
          return (
            d.scrollWidth <= d.clientWidth + 1 &&
            icon.right <= input.left &&
            input.right <= area.getBoundingClientRect().right + 1
          )
        }),
      )
      .toBe(true)
    await expect(button(bar, "Close")).toBeInViewport({ ratio: 0.99 })
    await expect(button(bar, "Save")).toBeInViewport({ ratio: 0.99 })
  }
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-" + browserName + ".png",
      animations: "disabled",
    })
  }
  await grid.locator(".world-search svg").click()
  await expect(grid.getByRole("textbox", { name: "Find a character" })).toBeFocused()
  await grid.getByRole("textbox", { name: "Find a character" }).fill("Fin Moss")
  await expect(grid.locator(".cw-person")).toHaveCount(1)
  await grid.locator(".cw-person").first().click()
  await expect(grid).toHaveCount(0)
  await expect(button(profile, "Character table")).toBeInViewport({ ratio: 0.99 })
  await expect(profile.getByRole("textbox", { name: /^Name\s*\*?$/ })).toHaveValue("Fin Moss")
})

test("preserve aliases and linked portraits when a production editor changes the cast", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id, grid, editor, bar, profile, modal } = await start(page)
  await button(grid, "Back").click()
  const aliases = profile.getByRole("textbox", { name: "Aliases" })
  await aliases.fill("M, M.L.")
  await button(profile, "Character table").click()
  await expect(button(modal, "Discard")).toBeVisible()
  await button(modal, "Cancel").click()
  await expect(aliases).toHaveValue("M, M.L.")
  await profile.getByRole("tab", { name: "Assets" }).click()
  await button(profile, "Add files").click()
  const add = page.getByRole("dialog", { name: "Add files" })
  await add.getByLabel("Choose file").setInputFiles({
    name: "Badge.png",
    mimeType: "image/png",
    buffer: await readFile("src-tauri/icons/128x128.png"),
  })
  await button(add, "Add · 1").click()
  await expect(profile.locator(".asset-entry")).toContainText("Badge.png")
  await button(profile, "Save").click()
  await expect(profile.locator(".sk-identity")).toContainText("Revision 2")
  const readProfile = (revision: number) =>
    call(page, "scriptCharacters", {
      id,
      revision,
      view: { kind: "profile", characterId: "c0" },
    })
  const before = await readProfile(2)
  expect(before.character.profile.portrait).toBe(before.assets[0].id)
  await button(profile, "Character table").click()
  await expect(grid.locator(".cw-person").first().locator("img")).toBeVisible()
  await button(grid, "Mira Lane · Voice actor").click()
  await editor.fill("Sam Lane")
  await button(bar, "Save").click()
  await expect(bar.getByRole("status").filter({ hasText: "Revision" })).toHaveText("Revision 3")
  const after = await readProfile(3)
  expect(after.character.profile).toEqual({
    ...before.character.profile,
    actor: "Sam Lane",
    aliases: "M, M.L.",
  })
  expect(after.assets).toEqual(before.assets)
})
