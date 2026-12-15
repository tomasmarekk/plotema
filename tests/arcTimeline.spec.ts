import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1460, height: 910 },
})

async function setup(page: Page, project: Project = example()) {
  async function invoke(action: "save" | "get", payload: object): Promise<Project> {
    const { origin } = new URL(page.url())
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const original = await invoke("save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character arcs").click()
  const desk = page.locator(".ca-desk")
  await expect(desk).toBeVisible()
  return { desk, original, read: () => invoke("get", { id: original.id }), dialog: page.getByRole("dialog") }
}

test("change the viewed arc while following a path and recompute the arrival after an edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, dialog, read } = await setup(page)
  await button(desk, "Check arrivals").click()
  await expect(desk.locator(".ca-detail h3")).toHaveText("The Logbook")
  await button(desk, "Check arrivals").click()
  await expect(desk.locator(".ca-detail h3")).toHaveText("Footsteps Below")
  await button(desk, "Compare paths").click()
  const positive = dialog.locator(".ca-arrival").filter({ hasText: "The bus fare" })
  await button(positive, "Follow a path").click()
  const order = desk.locator(".ca-order")
  await expect(order).toContainText("Trust in the caller · +4 → Footsteps Below")
  await expect(desk.locator(".ca-row")).toHaveCount(3)
  await button(desk, "Compare arcs").click()
  await dialog.getByLabel("Find an arc or character").fill("Duty")
  await dialog.getByRole("button", { name: /Duty to the living/ }).click()
  await expect(desk.locator(".ca-second")).toHaveCount(3)
  await expect(desk.locator(".ca-legend b")).toHaveText(["+2", "+1"])
  await button(desk, "Choose a character arc").click()
  await dialog.getByRole("button", { name: /Duty to the living/ }).click()
  await expect(order).toContainText("Duty to the living · -2 → Footsteps Below")
  await expect(desk.locator(".ca-second")).toHaveCount(0)
  await desk.locator(".ca-last button").click()
  await button(desk, "Edit turning point").click()
  await dialog.getByRole("slider").first().press("End")
  await button(dialog, "Save").click()
  await expect(order).toContainText("Duty to the living · +5 → Footsteps Below")
  await button(desk, "Next scene").click()
  await expect(desk.locator(".ca-levels strong")).toHaveText(["+5", "+1"])
  await button(desk, "Script order").click()
  await expect(desk.locator(".ca-row")).toHaveCount(8)
  await expect
    .poll(
      async () =>
        (await read()).characterArcs?.find((a) => a.id === "duty")?.points.find((p) => p.sceneId === "answer")
          ?.value,
    )
    .toBe(5)
})

test("navigate across pages, zoom, filter turning points and reach the inspector in a narrow view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  delete project.outline
  project.scenes.push(
    ...Array.from({ length: 94 }, (_, i) => ({
      id: "extra-" + i,
      title: "Crossing " + i,
      heading: "",
      synopsis: "",
      notes: "",
      status: "draft" as const,
      blocks: [{ kind: "action" as const, speaker: "", text: "A quiet moment", id: "line-" + i }],
      choices: [],
    })),
  )
  const { desk, original, read } = await setup(page, project)
  const current = desk.locator(".ca-column[aria-current]")
  await expect(current).toHaveAccessibleName(/The Night Watch/)
  const count = await desk.locator(".ca-column").count()
  await button(desk, "Zoom in").click()
  await expect.poll(() => desk.locator(".ca-column").count()).toBeLessThan(count)
  await current.press("End")
  await expect(current).toBeFocused()
  await expect(current).toHaveAccessibleName(/Crossing 93/)
  await expect(desk.locator(".ca-row[aria-current]")).toBeInViewport({ ratio: 0.97 })
  await page.setViewportSize({ width: 1280, height: 762 })
  await expect(desk.locator(".ca-row[aria-current]")).toBeInViewport({ ratio: 0.97 })
  await current.press("PageUp")
  await expect(current).toBeFocused()
  await expect(current).not.toHaveAccessibleName(/Crossing 93/)
  await current.press("Home")
  await expect(current).toHaveAccessibleName(/The Night Watch/)
  await desk.getByRole("button", { name: /^Unexpected arrival/ }).click()
  await expect(desk.locator(".ca-row")).toHaveCount(2)
  await desk.getByLabel("Filter scenes").fill("lantern room")
  await expect(desk.locator(".ca-row")).toHaveCount(1)
  await desk.locator(".ca-row").click()
  await expect(current).toHaveAccessibleName(/Footsteps Below/)
  await page.setViewportSize({ width: 390, height: 844 })
  await desk.locator(".ca-main .ca-jump").click()
  await expect(button(desk, "Compare paths")).toBeInViewport()
  await button(desk.locator(".ca-detail"), "Arc timeline").click()
  await expect(current).toBeInViewport()
  expect(
    await desk.locator(".ca-content").evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  expect(await read()).toEqual(original)
})

test("assign an unplaced draft to a free scene and seed its check from the new location", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const arc = project.characterArcs![0]
  arc.points = arc.points.filter((p) => p.sceneId !== "stairs")
  const { desk, dialog, read } = await setup(page, project)
  await desk.getByRole("button", { name: /Outside this sequence/ }).click()
  await button(desk, "Add turning point · Unplaced").click()
  await dialog.getByLabel("Title", { exact: true }).fill("Offers the key")
  await button(dialog, "Create").click()
  await desk.locator(".ca-row").filter({ hasText: "Offers the key" }).click()
  const scene = dialog.getByRole("combobox", { name: "Scene" })
  await scene.fill("The Logbook")
  const occupied = page.getByRole("option", { name: /The Logbook/ })
  await expect(occupied).toBeDisabled()
  await expect(occupied).toContainText("already has a turning point")
  await scene.press("Escape")
  await expect(button(dialog, "Save")).toBeDisabled()
  await scene.fill("Footsteps Below")
  await page.getByRole("option", { name: /Footsteps Below/ }).click()
  await dialog.getByRole("checkbox").press("Space")
  await expect(dialog.getByRole("slider").last()).toHaveValue("-4")
  await button(dialog, "Save").click()
  await expect(desk.locator(".ca-detail")).toContainText("Offers the key")
  await expect
    .poll(async () => (await read()).characterArcs?.[0].points.find((p) => p.title === "Offers the key"))
    .toMatchObject({ sceneId: "stairs", expected: -4 })
})

test("start without arcs, cancel an edit and restore a deleted arc with its point", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  delete project.characterArcs
  const { desk, dialog, read } = await setup(page, project)
  await button(desk, "Create").click()
  await dialog.getByLabel("Arc name").fill("Confidence")
  await button(dialog, "Create").click()
  await desk.locator(".ca-column[aria-current]").press("Enter")
  await dialog.getByLabel("Title", { exact: true }).fill("Let her speak")
  await button(dialog, "Create").click()
  await expect.poll(async () => (await read()).characterArcs?.[0].points).toHaveLength(1)
  const snapshot = (await read()).characterArcs
  await button(desk, "Edit character arc").click()
  await dialog.getByLabel("Arc name").fill("Test edit")
  await button(dialog, "Cancel").click()
  await button(dialog, "Discard").click()
  await expect(desk.locator(".ca-info h3")).toHaveText("Confidence")
  await button(desk, "Edit character arc").click()
  await button(dialog, "Delete character arc").click()
  await button(dialog, "Delete").click()
  await expect(desk.locator(".ca-blank")).toBeVisible()
  await expect.poll(async () => (await read()).characterArcs).toBeUndefined()
  await page.keyboard.press("Control+z")
  await expect(desk.locator(".ca-detail")).toContainText("Let her speak")
  await expect.poll(async () => (await read()).characterArcs).toEqual(snapshot)
})
