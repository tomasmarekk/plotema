import { expect, type Locator, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

async function enter(page: Page, project = example()) {
  const { origin } = new URL(page.url())
  async function request(action: "save" | "get", payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const original = await request("save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  return { original, read: () => request("get", { id: original.id }) }
}

async function sceneAction(page: Page, name: string) {
  await button(page, "Scene options").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}

async function choose(page: Page, dialog: Locator, field: string, value: string) {
  const combo = dialog.getByRole("combobox", { name: field, exact: true })
  await combo.fill(value)
  await page.getByRole("option").filter({ hasText: value }).click()
  await expect(combo).toHaveValue(value)
}

async function selectPassage(page: Page, quote: string) {
  const line = page.getByRole("textbox", { name: "Action 1", exact: true })
  await line.click()
  const start = (await line.inputValue()).indexOf(quote)
  expect(start).toBeGreaterThanOrEqual(0)
  await line.evaluate((el: HTMLTextAreaElement, range) => el.setSelectionRange(range.start, range.end), {
    start,
    end: start + quote.length,
  })
  return line
}

test("the script shortcut creates one linked element and its exact tag in a single undo step", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await enter(page)
  const quote = "great lens"
  const block = original.scenes[0].blocks[0]
  const line = await selectPassage(page, quote)
  await line.press("Control+Alt+t")
  const dialog = page.getByRole("dialog", { name: "Tag selection" })
  await expect(dialog.locator("blockquote")).toHaveText(quote)
  await button(dialog, "New element").click()
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(quote)
  await dialog.getByLabel("Owner", { exact: true }).fill("Art department")
  await choose(page, dialog, "World entry", "Lantern lens")
  await dialog.getByLabel("Element notes").fill("Match the brass mount.")
  await dialog.getByLabel("Quantity").fill("2")
  await dialog.getByLabel("Tag notes").fill("Include the close-up insert.")
  await button(dialog, "Save").click()
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).elements?.length).toBe(original.elements!.length + 1)
  const saved = await read()
  const lens = saved.elements!.find((item) => item.name === quote)!
  expect(lens).toMatchObject({
    category: "Props",
    owner: "Art department",
    entryId: "lens",
    status: "planned",
    notes: "Match the brass mount.",
  })
  expect(saved.breakdown?.filter((item) => item.elementId === lens.id)).toEqual([
    {
      id: expect.any(String),
      elementId: lens.id,
      quantity: 2,
      notes: "Include the close-up insert.",
      anchor: { sceneId: "watch", blockId: block.id, start: block.text.indexOf(quote), quote },
    },
  ])
  expect(saved.scenes).toEqual(original.scenes)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).elements).toEqual(original.elements)
  expect((await read()).breakdown).toEqual(original.breakdown)
})

test("a whole-scene requirement survives reload, edits by ID and can be removed without deleting its element", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await enter(page)
  await sceneAction(page, "Add scene requirement")
  const add = page.getByRole("dialog", { name: "Add scene requirement" })
  await choose(page, add, "Element", "Manifest page")
  await add.getByLabel("Quantity").fill("0")
  await expect(button(add, "Save")).toBeDisabled()
  await add.getByLabel("Quantity").fill("3")
  await add.getByLabel("Tag notes").fill("Desk inserts")
  await button(add, "Save").click()
  await expect(add).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).breakdown?.length).toBe(original.breakdown!.length + 1)
  const added = (await read()).breakdown!.find((t) => t.notes === "Desk inserts")!
  expect(added).toMatchObject({ elementId: "log-page", quantity: 3 })
  expect(added.anchor).toEqual({ sceneId: "watch" })
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await page.reload()
  await button(page, original.title).click()
  await sceneAction(page, "Scene breakdown")
  const requirements = page.getByRole("complementary", { name: "Scene requirements" })
  const row = requirements.getByRole("article").filter({ hasText: "Desk inserts" })
  await expect(row).toContainText("× 3")
  await button(row, "Edit tag").click()
  const edit = page.getByRole("dialog", { name: "Edit tag" })
  await edit.getByLabel("Quantity").fill("4")
  await button(edit, "Save").click()
  await expect(row).toContainText("× 4")
  await expect
    .poll(async () => (await read()).breakdown?.find((t) => t.id === added.id))
    .toEqual({
      ...added,
      quantity: 4,
    })
  await button(row, "Edit tag").click()
  await button(edit, "Delete").click()
  const confirm = page.getByRole("dialog", { name: "Delete" })
  await expect(confirm).toContainText("The element stays in the project.")
  await button(confirm, "Delete").click()
  await expect.poll(async () => (await read()).breakdown).toEqual(original.breakdown)
  expect((await read()).elements).toEqual(original.elements)
})

test("the toolbar keeps UTF-16 offsets across line endings and rejects a duplicate placement", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const quote = "static"
  project.scenes[0].blocks[0].text += "\r\n📻 A burst of static."
  const { original, read } = await enter(page, project)
  const block = original.scenes[0].blocks[0]
  const dialog = page.getByRole("dialog", { name: "Tag selection" })
  async function tagStatic() {
    await selectPassage(page, quote)
    await button(page, "Tag passage").click()
    await expect(dialog.locator("blockquote")).toHaveText(quote)
    await choose(page, dialog, "Element", "Radio static")
  }
  await tagStatic()
  await button(dialog, "Save").click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await read()).breakdown?.length).toBe(original.breakdown!.length + 1)
  const saved = await read()
  expect(
    saved.breakdown!.find((t) => t.elementId === "signal-hiss" && t.anchor.blockId === block.id)?.anchor,
  ).toEqual({ sceneId: "watch", blockId: block.id, start: block.text.indexOf(quote), quote })
  await tagStatic()
  await expect(button(dialog, "Save")).toBeDisabled()
  await expect(dialog.getByRole("alert")).toHaveText("This element is already tagged here.")
  await button(dialog, "Cancel").click()
  await expect(dialog).toHaveCount(0)
  expect(await read()).toEqual(saved)
})
