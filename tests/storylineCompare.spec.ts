import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), res.ok() ? action : await res.text()).toBe(200)
  return res.json()
}
function crossing() {
  const project = makeProject("After the thaw", "")
  project.characters = [{ id: "jo", name: "Jo Sinclair", description: "", color: "#9daefe" }]
  const names = [
    "Black ice",
    "The missed call",
    "Freight manifest",
    "A quiet platform",
    "The missing key",
    "Safe passage",
    "Forgotten route",
    "Second shift",
    "Under the bridge",
    "The ticket office",
    "At first light",
    "Last train",
  ]
  project.scenes = names.map((name, i) => ({
    ...makeScene(name),
    id: "s" + i,
    heading: ["EXT. NORTH PIER – NIGHT", "INT. SIGNAL BOX – NIGHT", "INT. STATION – DAWN"][i % 3],
    section: i < 6 ? "Departure" : "Transit",
    blocks: [
      i === 2 ? makeBlock("dialogue", "Check the number.", "jo") : makeBlock("action", "The river is still."),
    ],
    status: i === 1 ? "review" : i === 2 ? "final" : "draft",
  }))
  project.scenes[1].storylineIds = ["river", "freight"]
  project.scenes[2].storylineIds = ["freight", "river"]
  project.scenes[3].storylineIds = ["freight"]
  project.scenes[4].storylineIds = ["return"]
  project.scenes[5].storylineIds = ["river", "return"]
  project.scenes[6].productionNumber = "7B"
  project.scenes[6].omitted = true
  project.scenes[6].storylineIds = ["river"]
  project.storylines = [
    {
      id: "river",
      title: "The frozen river",
      color: "#a1bafd",
      summary: "",
      status: "draft",
      beats: [
        { id: "thin", title: "Cracks in the ice", description: "", sceneId: "s0", status: "draft" },
        { id: "manifest", title: "A false lead", description: "", sceneId: "s2", status: "review" },
        { id: "letter", title: "The final warning", description: "", sceneId: "s2", status: "draft" },
      ],
    },
    {
      id: "return",
      title: "Jo’s return",
      color: "#dfab74",
      summary: "",
      status: "draft",
      beats: [
        { id: "ticket", title: "An old promise", description: "", sceneId: "s0", status: "draft" },
        { id: "gate", title: "The barrier opens", description: "", sceneId: "s7", status: "draft" },
      ],
    },
    { id: "freight", title: "Lost cargo", color: "#7dc2a1", summary: "", status: "draft", beats: [] },
  ]
  return project
}
const panel = (page: Page) => page.getByRole("region", { name: "Compare", exact: true })
const row = (page: Page, title: string) => panel(page).locator(".scx-row").filter({ hasText: title })
const box = (page: Page, name: string) => panel(page).getByRole("checkbox", { name, exact: true })
async function enter(page: Page, project = crossing()) {
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Compare").click()
  await expect(panel(page)).toBeVisible()
  return { saved, head: () => request(page, "get", { id: saved.id }) }
}
test("move explicit scene links in one revision, retaining beats and unrelated storylines, then undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head } = await enter(page)
  const list = panel(page)
  await button(list, "A only 2").click()
  await box(page, "Select all matches").press("Space")
  await button(list, "Edit links").click()
  const modal = page.getByRole("dialog", { name: "Edit links" })
  await expect(button(modal, "Apply changes")).toBeDisabled()
  await button(modal, "No change The frozen river").click()
  await page
    .getByRole("listbox", { name: "The frozen river" })
    .getByRole("option", { name: "Remove direct link" })
    .click()
  await button(modal, "No change Jo’s return").click()
  await page
    .getByRole("listbox", { name: "Jo’s return" })
    .getByRole("option", { name: "Add direct link" })
    .click()
  await expect(modal.locator(".scx-diff").filter({ hasText: "Freight manifest" })).toContainText(
    "Linked through a beat",
  )
  await expect(modal.locator(".scx-diff").filter({ hasText: "The missed call" })).toContainText("Unlinked")
  await button(modal, "Apply changes").click()
  await expect(button(list, "A only 0")).toHaveAttribute("aria-pressed", "true")
  await expect(button(list, "Both 3")).toBeVisible()
  await expect(button(list, "B only 3")).toBeVisible()
  await expect.poll(async () => (await head()).revision).toBe(saved.revision + 1)
  const after = await head()
  const expected = structuredClone(saved.scenes)
  expected[1].storylineIds = expected[2].storylineIds = ["freight", "return"]
  expect(after.scenes).toEqual(expected)
  expect(after.storylines).toEqual(saved.storylines)
  await page.keyboard.press("Control+z")
  await expect.poll(async () => (await head()).scenes).toEqual(saved.scenes)
  await expect(button(list, "A only 2")).toBeVisible()
  await expect(box(page, "Select all matches")).not.toBeChecked()
})
test("filter by cast, secondary beat and production number, swap tracks and export the matches", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page)
  const list = panel(page)
  const search = list.getByRole("textbox", { name: "Find a scene, beat, character or location" })
  await button(list, "Neither 5").click()
  await expect(row(page, "A quiet platform")).toBeVisible()
  await button(list, "All 11").click()
  await box(page, "Select all matches").press("Space")
  await search.fill("Jo Sinclair")
  await expect(row(page, "Freight manifest")).toBeVisible()
  await expect(box(page, "Select all matches")).not.toBeChecked()
  await search.fill("final warning")
  await expect(button(list, "A only 1")).toBeVisible()
  await button(list, "Swap storylines").click()
  await expect(button(list, "B only 1")).toBeVisible()
  const download = page.waitForEvent("download")
  await button(list, "Export matching scenes as CSV").click()
  const file = await readFile(await (await download).path(), "utf8")
  expect(file).toContain("Freight manifest")
  expect(file).toContain("A false lead\nThe final warning")
  expect(file).not.toContain("A quiet platform")
  expect(file.indexOf("Jo’s return")).toBeLessThan(file.indexOf("The frozen river"))
  await search.fill("#7B")
  await expect(button(list, "Export matching scenes as CSV")).toBeDisabled()
  await box(page, "Include omitted scenes").press("Space")
  await expect(row(page, "Forgotten route")).toContainText("Omitted")
  await search.fill("")
  await expect(button(list, "All 12")).toBeVisible()
  await list.getByRole("combobox", { name: "Storyline B" }).fill("Lost")
  await page.getByRole("option", { name: /Lost cargo/ }).click()
  await expect(button(list, "Both 0")).toBeVisible()
  await expect(button(list, "B only 3")).toBeVisible()
})
test("a beat does not lock the independent direct assignment or change the compared pair", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head } = await enter(page)
  const list = panel(page)
  await button(list, "Assign storylines · 01 · Black ice").click()
  const modal = page.getByRole("dialog")
  const river = modal.getByRole("checkbox", { name: /The frozen river/ })
  await expect(river).not.toBeChecked()
  await river.press("Space")
  await button(modal, "Save").click()
  await expect.poll(async () => (await head()).scenes[0].storylineIds).toEqual(["river"])
  await expect(button(list, "Both 2")).toBeVisible()
  await button(list, "Edit beat · An old promise").click()
  await modal.getByLabel("Title", { exact: true }).fill("Farewell")
  await button(modal, "Save").click()
  await expect(button(list, "Edit beat · Farewell")).toBeVisible()
  await expect(list.getByRole("combobox", { name: "Storyline B" })).toHaveValue("Jo’s return")
  await button(list, "Assign storylines · 01 · Black ice").click()
  await expect(river).toBeChecked()
  await river.press("Space")
  await button(modal, "Save").click()
  await expect.poll(async () => (await head()).scenes[0].storylineIds ?? []).toEqual([])
  expect((await head()).storylines![0]).toEqual(saved.storylines![0])
  await expect(button(list, "Both 2")).toBeVisible()
})

test("range and all-matches selection cross page boundaries, filter changes clear the set", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = crossing()
  for (let i = 12; i < 91; i++) p.scenes.push(makeScene("Crossing " + (i + 1)))
  const { head } = await enter(page, p)
  const list = panel(page)
  await expect(list.locator(".scx-row")).toHaveCount(40)
  await box(page, "Select scene · 01 · Black ice").press("Space")
  await button(list, "Next page of scenes").click()
  await box(page, "Select scene · 42 · Crossing 42").press("Shift+Space")
  await expect(list.locator(".scx-actions")).toContainText("Selected 41")
  await button(list, "Clear selection").click()
  await box(page, "Select all matches").press("Space")
  await expect(list.locator(".scx-actions")).toContainText("Selected 90")
  await button(list, "Edit links").click()
  const modal = page.getByRole("dialog")
  await button(modal, "No change The frozen river").click()
  await page.getByRole("option", { name: "Add direct link" }).click()
  await expect(modal.locator(".scx-summary")).toContainText("Changes 87")
  await expect(modal.locator(".scx-diff")).toHaveCount(25)
  await button(modal, "Cancel").click()
  await button(list, "Both 2").click()
  await expect(box(page, "Select all matches")).not.toBeChecked()
  await button(list, "All 90").click()
  await expect(button(list, "Previous page of scenes")).toBeDisabled()
  await box(page, "Select all matches").press("Space")
  await button(list, "Edit links").click()
  await button(modal, "No change The frozen river").click()
  await page.getByRole("option", { name: "Add direct link" }).click()
  await button(modal, "Apply changes").click()
  await expect
    .poll(
      async () => (await head()).scenes.filter((s) => !s.omitted && s.storylineIds?.includes("river")).length,
    )
    .toBe(90)
})
test("single storyline at compact widths shows every action without horizontal scrolling", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = crossing()
  p.storylines = p.storylines!.slice(0, 1)
  for (const scene of p.scenes) scene.storylineIds = scene.storylineIds?.filter((id) => id === "river")
  await enter(page, p)
  const list = panel(page)
  await button(list, "Unlinked 7").click()
  await box(page, "Select all matches").press("Space")
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(button(list, "Edit links")).toBeInViewport()
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(
      await list.locator(".scx-list").evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
  await button(list, "Edit links").click()
  await expect(page.getByRole("dialog").locator(".select__trigger")).toHaveCount(1)
})
