import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

const dialog = (page: Page) => page.getByRole("dialog").last()

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function open(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await file(page, "Screenplay setup")
  return page.locator(".ss-sheet")
}

async function file(page: Page, label: string) {
  await button(page.locator(".pg-head"), "File").click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("issue numbers across a large script, recover a dropped save and print a limited proof", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(100000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  for (let i = p.scenes.length; i < 526; i++) {
    const scene = makeScene("Landing " + i)
    scene.heading = "INT. STATION " + i + " - NIGHT"
    scene.blocks[0].text = "Signal " + i + " appears over the water."
    p.scenes.push(scene)
    p.outline!.push({ type: "scene", id: scene.id })
  }
  const saved = await call(page, "save", { project: p })
  const { id } = saved
  const notes = []
  let seed = 937
  for (const scene of saved.scenes.slice(8, 488)) {
    const after = scene.notes
    scene.notes = Array.from({ length: 1550 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 港"
    }).join("")
    notes.push({ id: scene.id, before: scene.notes, after })
  }
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
  await call(page, "expandScript", { id, revision: 1, project: saved })
  const offsets: number[] = [],
    writes: object[] = [],
    actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "scriptSetup") offsets.push(payload.offset)
    if (action === "saveScriptSetup") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const modal = await open(page, p.title)
  await modal.getByLabel("Start at", { exact: true }).fill("10")
  expect(offsets).toEqual([0, 256, 512])
  await button(modal, "Fill gaps").click()
  const search = modal.getByLabel("Find a scene, heading or number")
  await search.fill("Landing 523")
  await expect(modal.locator(".ss-scene")).toHaveCount(1)
  await modal.getByLabel("Scene number · 524").fill("533A")
  await modal.getByText("Omitted", { exact: true }).click()
  await search.fill("Landing 524")
  await modal.getByText("Start on new page", { exact: true }).click()
  await shot(page, "setup-" + browserName)
  await modal.getByRole("tab", { name: "Title page" }).click()
  await modal.getByLabel("Authors", { exact: true }).fill("Lane Park")
  await modal.getByLabel("Contact", { exact: true }).fill("Desk 49")
  await button(modal, "Save").click()
  const bar = page.locator(".pg-wording")
  await expect(bar).toContainText("Screenplay setup · 527 · Revision 3")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(JSON.stringify(writes[0])).not.toContain("Signal")
  await button(bar, "Undo").click()
  await expect(bar).toContainText("Revision 4")
  await button(bar, "Redo").click()
  await expect(bar).toContainText("Revision 5")
  await file(page, "Page preview")
  const proof = page.locator(".proof")
  const paper = proof.locator(".proof-scroll svg.proof-paper")
  await expect(paper).toContainText("Lane Park")
  expect(offsets).toEqual([0, 256, 512, 0, 256, 512])
  await expect(paper).not.toContainText("Desk 49")
  await proof.getByText("Include contact details", { exact: true }).click()
  await expect(paper).toContainText("Desk 49")
  await proof.getByText("Include contact details", { exact: true }).click()
  await expect(paper).not.toContainText("Desk 49")
  await proof.getByRole("button", { name: /Paper size/ }).click()
  await page.getByRole("option", { name: "A4", exact: true }).click()
  await expect(paper).toHaveAttribute("viewBox", "0 0 595.28 841.89")
  for (const [label, query] of [
    ["From scene", "Landing 522"],
    ["To scene", "Landing 524"],
  ]) {
    const field = proof.getByRole("combobox", { name: label })
    await field.fill(query)
    await page.getByRole("option").filter({ hasText: query }).click()
    await expect(field).toHaveValue(new RegExp(query))
  }
  await expect(proof.locator(".proof-scenes")).not.toContainText("Landing 525")
  await button(proof, "Next page").click()
  await expect(paper).toContainText("533A")
  await expect(paper).toContainText("OMITTED")
  await expect(paper).not.toContainText("STATION 523")
  await shot(page, "desk-" + browserName)
  await proof.getByRole("button", { name: /Pages/ }).click()
  await page.getByRole("option", { name: "Page range", exact: true }).click()
  await proof.getByLabel("Script pages", { exact: true }).fill("2")
  await expect(paper).toContainText("STATION 524")
  const download = page.waitForEvent("download")
  await button(proof, "Save PDF").click()
  const bytes = await readFile(await (await download).path())
  expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.7")
  expect(bytes.toString("latin1")).toContain("/Count 1 /Kids")
  expect(bytes.toString("latin1")).toContain("/St 2 >>")
  await button(proof, "Open scene in script").click()
  await expect(page.locator(".sw-head")).toContainText("Landing 524")
  expect(actions).toContain("scriptProofPdf")
  for (const name of ["get", "paginate", "screenplayPdf", "compactScript"])
    expect(actions).not.toContain(name)
  await call(page, "saveScriptCards", { id, revision: 5, notes })
  const full = await call(page, "compactScript", { id, revision: 6 })
  expect(full.id).toBe(id)
  expect(full.titlePage).toEqual({ authors: "Lane Park", contact: "Desk 49" })
  expect(full.scenes[523]).toMatchObject({ id: p.scenes[523].id, productionNumber: "533A", omitted: true })
  expect(full.scenes[524].pageBreakBefore).toBe(true)
  expect(full.scenes[523].blocks).toEqual(saved.scenes[523].blocks)
  expect(errors).toEqual([])
})

test("keep only local screenplay edits available after a competing save", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const source = example()
  source.titlePage = { contact: "Do not copy unchanged fields" }
  const { id } = await call(page, "save", { project: source })
  await call(page, "expandScript", { id, revision: 1 })
  const modal = await open(page, source.title)
  await modal.getByLabel("Scene number · 01").fill("217")
  await call(page, "saveScriptCards", { id, revision: 2, edits: [{ id: "watch", synopsis: "Another edit" }] })
  await page.keyboard.press("Control+s")
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal, "Copy changes").click()
  const popup = dialog(page)
  const draft = JSON.parse(await popup.getByLabel("Changes", { exact: true }).inputValue())
  expect(draft).toEqual({
    id,
    revision: 2,
    rows: [{ id: "watch", number: "217", omitted: false, pageBreak: false }],
  })
  await button(popup, "Close").click()
  await page.setViewportSize({ width: 410, height: 790 })
  await expect(button(modal, "Copy changes")).toBeInViewport()
  await shot(page, "conflict-" + browserName)
  await button(modal, "Cancel").click()
  await button(popup, "Discard").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  await file(page, "Screenplay setup")
  await expect(modal.getByLabel("Scene number · 01")).toHaveValue("")
  await button(modal, "Cancel").click()
  await button(page.locator(".pg-head"), "File").focus()
  await page.keyboard.press("Control+p")
  await expect(page.locator(".proof-scroll svg.proof-paper")).toBeVisible()
})
