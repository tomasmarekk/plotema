import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, type Project } from "../src/model"
import { test, button, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
async function open(page: Page, grow = false) {
  const project = makeProject("Departure announcements for the overnight train", "First call")
  project.characters = [{ id: "ida", name: "Ida Lee", color: "#117799", description: "" }]
  const scene = project.scenes[0]
  project.outline = [{ type: "scene", id: scene.id }]
  scene.blocks = Array.from({ length: 48 }, (_, index) => {
    const text = index === 0 ? "Ready" : "Signal " + index + " 海"
    return { ...makeBlock("dialogue", text, "ida"), id: "line" + index, meta: { status: "review" as const } }
  })
  const { id, title } = project
  if (grow) {
    const book = await call(page, "save", { project })
    growCastProject(book)
    await call(page, "expandScript", { id, revision: 1, project: book })
  } else await call(page, "createPagedScript", { project })
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const row = (n: number) => grid.locator("[data-line-id=line" + n + "]")
  const header = grid.locator("header")
  const revision = (n: number) => expect(header).toContainText("Revision " + n)
  const undo = button(header, "Undo")
  const redo = button(header, "Redo")
  await expect(row(1)).toBeVisible()
  await expect(undo).toBeDisabled()
  await expect(redo).toBeDisabled()
  return { id, sceneId: scene.id, grid, header, row, revision, undo, redo }
}

test("undo and redo one cross-page batch after growth even if its restore reply is lost", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { id, sceneId, grid, header, row, revision, undo, redo } = await open(page, true)
  await revision(2)
  const search = grid.getByRole("searchbox")
  await search.fill("Signal")
  await expect(row(0)).toHaveCount(0)
  const pick = (n: number) => row(n).getByRole("checkbox")
  const state = (n: number, label: string) => button(row(n), "Source · Status · line" + n + " · " + label)
  await pick(2).press("Space")
  await button(grid, "Next page").click()
  await pick(46).press("Space")
  const batch = button(grid, "Edit selection · 2")
  await batch.click()
  await page.getByRole("menuitem", { name: "Source · Status" }).click()
  const form = page.getByRole("dialog", { name: "Source · Status · 2" })
  await form.getByRole("radio", { name: "Final" }).press("Space")
  await button(form, "Apply changes").click()
  await revision(3)
  await expect(state(46, "Final")).toBeVisible()
  const attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "restoreScriptRevision") return route.continue()
    attempts.push(payload.requestId)
    if (attempts.length !== 1) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort()
  })
  await row(46).press("Control+z")
  await revision(4)
  await expect(state(46, "In review")).toBeVisible()
  await expect(redo).toBeFocused()
  await expect(pick(46)).toBeChecked()
  await expect(batch).toBeEnabled()
  await expect(search).toHaveValue("Signal")
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toBeTruthy()
  expect(attempts[1]).toBe(attempts[0])
  await redo.press("Control+Shift+z")
  await revision(5)
  await expect(state(46, "Final")).toBeVisible()
  await expect(undo).toBeFocused()
  await expect(redo).toBeDisabled()
  await row(46).press("F2")
  await expect(row(46).getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(row(45).getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(row(45)).toBeFocused()
  await expect(pick(46)).toBeChecked()
  await revision(5)
  for (const rev of [3, 4, 5]) {
    const {
      scenes: [scene],
    } = await call(page, "scriptRevisionScene", {
      id,
      sceneId,
      revision: 5,
      sourceRevision: rev,
    })
    expect(scene.blocks.filter((b) => b.meta?.status === "final").map((b) => b.id)).toEqual(
      rev === 4 ? [] : ["line2", "line46"],
    )
  }
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(button(header, "Close")).toBeInViewport({ ratio: 1 })
  expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/history-" + browserName + ".png" })
  await undo.click()
  await revision(6)
  await expect(state(46, "In review")).toBeVisible()
  await expect(redo).toBeFocused()
  await row(45).press("F2")
  await expect(row(45).getByRole("textbox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(row(45)).toBeFocused()
  await expect(row(45)).toBeInViewport()
  await revision(6)
})

test("text inputs own their undo and an intervening save cannot be restored over", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { grid, row, revision, undo, redo, id } = await open(page)
  const draft = row(3).getByRole("textbox")
  await row(3).press("F2")
  await draft.fill("First departure")
  await draft.press("Control+s")
  await revision(2)
  await expect(undo).toBeEnabled()
  await row(4).press("F2")
  const input = row(4).getByRole("textbox")
  await input.press("End")
  await input.press("a")
  await expect(input).toHaveValue("Signal 4 海a")
  await input.press("Control+z")
  await expect(input).toHaveValue("Signal 4 海")
  await revision(2)
  await input.press("Escape")
  await undo.click()
  await revision(3)
  await expect(row(3)).toContainText("Signal 3 海")
  await expect(redo).toBeEnabled()
  await row(3).press("F2")
  await draft.fill("Branch departure")
  await draft.press("Control+s")
  await revision(4)
  await expect(undo).toBeEnabled()
  await expect(redo).toBeDisabled()
  await call(page, "applyScriptDialogue", {
    id,
    revision: 4,
    lineIds: ["line4"],
    change: { assignee: "Jules" },
  })
  await undo.click()
  await expect(grid.getByRole("alert")).toContainText("The script changed")
  await expect(undo).toBeDisabled()
  await button(grid, "Load latest").click()
  await revision(5)
  await expect(button(row(4), "Assigned to · line4 · Jules")).toBeVisible()
  await expect(row(3)).toContainText("Branch departure")
  await expect(undo).toBeDisabled()
  await expect(redo).toBeDisabled()
})

test("schema history restores the corresponding columns without dropping checked lines", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { grid, row, revision, undo, redo } = await open(page)
  const picked = row(2).getByRole("checkbox")
  await picked.press("Space")
  await button(grid, "Production fields").click()
  const form = page.locator(".lf-sheet")
  await button(form, "Add field").click()
  await form.getByLabel("Field name", { exact: true }).fill("Booth")
  await button(form, "Save fields").click()
  const booth = grid.getByRole("columnheader", { name: "Booth" })
  await revision(2)
  await expect(booth).toHaveCount(1)
  await undo.click()
  await revision(3)
  await expect(picked).toBeChecked()
  await expect(booth).toHaveCount(0)
  await redo.press("Control+y")
  await revision(4)
  await expect(picked).toBeChecked()
  await expect(booth).toHaveCount(1)
  await expect(redo).toBeDisabled()
})
