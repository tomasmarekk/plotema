import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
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

const script = (page: Page) => page.locator(".script-pane")
const active = (page: Page) => script(page).locator(".manuscript")
const line = (page: Page, id: string) => script(page).locator("#b-" + id)
const head = (page: Page) => active(page).locator(".slug")

const dialog = (page: Page) => page.getByRole("dialog", { name: "Scene collections", exact: true })
const bar = (page: Page) => script(page).locator(".flow-bar")
const open = async (page: Page) => {
  await button(page, "View").click()
  await page.getByRole("menuitem", { name: "Scene collections", exact: true }).click()
  await expect(dialog(page)).toBeVisible()
  return dialog(page)
}
async function fixture(page: Page, n = 5) {
  const project = makeProject("The arrivals", "Platform")
  project.characters = [
    { id: "lee", name: "Lee", description: "", color: "#998877" },
    { id: "vera", name: "Vera", description: "", color: "#556677" },
  ]
  project.scenes = Array.from({ length: n }, (_, i) => ({
    ...makeScene("Stop " + (i + 1)),
    id: "scene-" + i,
    heading: "EXT. TRACK " + (i + 1) + " - DAY",
    blocks: [
      { ...makeBlock("action", "Steam rises."), id: "a" + i },
      {
        ...makeBlock("dialogue", i % 2 === 0 ? "Keep the ticket." : "I saw a train.", "lee"),
        id: "b" + i,
        meta: i % 2 === 0 ? { listener: "vera" } : undefined,
      },
    ],
  }))
  project.storylines = [
    {
      id: "ferry",
      title: "Last ferry",
      color: "#998877",
      summary: "",
      status: "draft",
      beats: [{ id: "tide", sceneId: "scene-2", title: "The tide", description: "", status: "draft" }],
    },
  ]
  project.scenes[0].storylineIds = ["ferry"]
  project.scenes[1].castIds = ["vera"]
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(active(page).locator(".scene-title")).toHaveText("Stop 1")
  return saved
}
async function choose(page: Page, label: string, name: string) {
  const input = dialog(page).getByRole("combobox", { name: label, exact: true })
  await input.click()
  await input.fill(name)
  await page.getByRole("option", { name, exact: true }).click()
}
async function save(page: Page, name: string) {
  await button(dialog(page), "Save collection").click()
  const form = page.getByRole("dialog", { name: "Save collection", exact: true })
  await form.getByLabel("Name", { exact: true }).fill(name)
  await button(form, "Save").click()
  await expect(form).toBeHidden()
  await expect(button(dialog(page), "Saved collections")).toContainText(name)
}
test("a writing pass keeps the original scene and paragraph identities as its matching words are edited", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await fixture(page)
  const form = await open(page)
  await form.locator(".cl-find label").click({ position: { x: 14, y: 16 } })
  await expect(form.getByLabel("Find in scenes")).toBeFocused()
  await page.keyboard.type("ticket")
  await button(form, "Open collection · 3").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("1 / 3")
  await expect(script(page).locator(".flow-skipped").first()).toContainText("Scenes skipped · 1")
  await expect(line(page, "b1")).toHaveCount(0)
  const hit = active(page).locator('[data-collection-hit="true"] textarea#b-b0')
  await expect(hit).toHaveCount(1)
  await line(page, "b0").fill("Take this.")
  await expect(hit).toHaveCount(0)
  await expect(line(page, "b0")).toBeFocused()
  await page.keyboard.press("Alt+PageDown")
  await expect(active(page)).toHaveAttribute("data-scene", "scene-2")
  await expect(head(page)).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(line(page, "b0")).toBeFocused()
  await line(page, "a2").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-2")
  await expect(line(page, "a2")).toBeFocused()
  await line(page, "a2").fill("At noon.")
  await page.keyboard.press("Control+z")
  await expect(line(page, "a2")).toHaveValue("Steam rises.")
  await expect(line(page, "b0")).toHaveValue("Take this.")
  await page.keyboard.press("Control+s")
  const current = () => request(page, "get", { id: p.id })
  await expect.poll(async () => (await current()).scenes[0].blocks[1].text).toBe("Take this.")
  expect((await current()).scenes.slice(1)).toEqual(p.scenes.slice(1))
  await button(bar(page), "Show neighboring scenes").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("3 / 5")
  await line(page, "b1").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-1")
  await button(bar(page), "Hide neighboring scenes").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-2")
  await button(bar(page), "Scene collections").click()
  await expect(form.locator(".cl-row")).toHaveCount(2)
  await button(form, "Close").click()
  await button(bar(page), "Leave collection").click()
  await expect(bar(page)).toHaveCount(0)
  await expect(active(page)).toHaveAttribute("data-scene", "scene-2")
})
test("two actors, address and storyline filters can be saved, reopened and removed without a project edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await fixture(page)
  await button(script(page), "Script view").click()
  await page.getByRole("menuitem", { name: "Scene collections" }).click()
  const form = dialog(page)
  await choose(page, "Character", "Lee")
  await choose(page, "Also present", "Vera")
  await expect(form.locator(".cl-row")).toHaveCount(4)
  await form.getByRole("button", { name: /Participation/ }).click()
  await page.getByRole("option", { name: "Direct dialogue" }).click()
  await expect(form.locator(".cl-row")).toHaveCount(3)
  await choose(page, "Storyline", "Last ferry")
  await expect(form.locator(".cl-row")).toHaveCount(2)
  await expect(form.locator(".cl-row").first()).toContainText("Lee · Keep the ticket.")
  await save(page, "At the pier")
  await button(form, "Close").click()
  await open(page)
  await button(form, "Saved collections").click()
  await page.getByRole("menuitem", { name: "At the pier" }).click()
  await expect(form.locator(".cl-row")).toHaveCount(2)
  await expect(form.locator(".cl-row").last()).toContainText("Stop 3")
  await button(form, "Delete collection").click()
  await button(page.getByRole("dialog", { name: "Delete collection" }), "Delete").click()
  await expect(button(form, "Saved collections")).toHaveText("Saved collections")
  await button(form, "Close").click()
  expect(await request(page, "get", { id: p.id })).toEqual(p)
})
test("hand selection spans result pages and compact screens and opens at the chosen scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await fixture(page, 92)
  const form = await open(page)
  await expect(form.locator(".cl-row")).toHaveCount(30)
  await form.getByRole("tab", { name: "By hand" }).click()
  await button(form, "Clear selection").click()
  await form.locator(".cl-row .cl-name").first().click()
  await button(form, "Continue").click()
  await form.locator(".cl-row .cl-name").first().click()
  await expect(button(form, "Open collection · 2")).toBeEnabled()
  await form.getByRole("tab", { name: "By criteria" }).click()
  await expect(button(form, "Open collection · 92")).toBeEnabled()
  await form.getByRole("tab", { name: "By hand" }).click()
  await expect(button(form, "Open collection · 2")).toBeEnabled()
  await form.getByRole("checkbox", { name: "Show selected only" }).press("Space")
  await expect(form.locator(".cl-row")).toHaveCount(2)
  for (const width of [1440, 810, 680, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await expect.poll(() => form.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect
      .poll(() => form.locator(".cl-find input").evaluate((el) => el.clientWidth))
      .toBeGreaterThan(145)
  }
  await form
    .locator(".cl-row")
    .last()
    .getByRole("button", { name: /^Open collection/ })
    .click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-30")
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 2")
  await button(bar(page), "Previous scene").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-0")
  await expect(line(page, "b1")).toHaveCount(0)
})

test("character and storyline sheets open their own criteria and a saved hand list survives reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await fixture(page)
  const tab = (name: string) => page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
  const form = dialog(page)
  await tab("Characters").click()
  await button(page.locator(".cast-header"), "Scene collections").click()
  await expect(form.getByRole("combobox", { name: "Character", exact: true })).toHaveValue("Lee")
  await expect(button(form, "Open collection · 5")).toBeEnabled()
  await button(form, "Close").click()
  await tab("Storylines").click()
  await button(page, "Scene collections").click()
  await expect(form.getByRole("combobox", { name: "Storyline", exact: true })).toHaveValue("Last ferry")
  await expect(button(form, "Open collection · 2")).toBeEnabled()
  await form.getByRole("tab", { name: "By hand" }).click()
  await form.locator(".cl-row .cl-name").first().click()
  await save(page, "Tide only")
  await button(form, "Open collection · 1").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-2")
  await page.reload()
  await button(page, "The arrivals").click()
  await open(page)
  await button(form, "Saved collections").click()
  await page.getByRole("menuitem", { name: "Tide only" }).click()
  await expect(form.getByRole("tab", { name: "By hand" })).toHaveAttribute("aria-selected", "true")
  await expect(form.locator(".cl-row[data-selected]")).toHaveCount(1)
  await expect(form.locator(".cl-row[data-selected]")).toContainText("Stop 3")
})
