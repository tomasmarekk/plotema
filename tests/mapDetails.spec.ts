import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1540, height: 940 },
})

async function setup(page: Page, sample = example()) {
  const { origin } = new URL(page.url())
  async function call(action: string, payload: object): Promise<Project> {
    const res = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(res.status(), action).toBe(200)
    return res.json()
  }
  const saved = await call("save", { project: sample })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  const tab = (name: string) => page.getByRole("tab", { name, exact: true }).first()
  await tab("Story map").click()
  const graph = page.locator(".story-graph:not(.compact)")
  const node = (key: string) => graph.locator('[data-scene="' + key + '"]')
  const dialog = page.getByRole("dialog")
  const group = button(graph, "Group view")
  await group.click()
  return { saved, head: () => call("get", { id: saved.id }), graph, node, dialog, tab, group }
}

test("unfold only the requested branches, remember the view and close a parent without editing the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, node, tab, group } = await setup(page)
  await button(graph, "Expand here · The Call").press("Enter")
  await expect(node("scene/watch")).toBeVisible()
  await expect(node("group/call")).toHaveCount(0)
  await expect(node("group/crossing")).toBeVisible()
  await button(graph, "Expand here · The lost ferry").click()
  await expect(node("scene/answer")).toBeVisible()
  await expect(node("scene/log")).toBeVisible()
  await expect(graph.locator(".graph-start")).toHaveCount(1)
  await tab("Structure").click()
  await tab("Story map").click()
  await group.click()
  await expect(node("scene/log")).toBeVisible()
  await button(node("scene/watch"), "Collapse group · The Call").click()
  await expect(node("group/call")).toBeVisible()
  await expect(button(graph, "Collapse all")).toHaveCount(0)
  await button(graph, "Expand here · The Call").click()
  await expect(node("group/verify")).toBeVisible()
  await button(graph, "Collapse all").click()
  await expect(graph.locator(".graph-node")).toHaveCount(3)
  expect(await head()).toEqual(saved)
})

test("show both ends of a particular connection, navigate and edit the exact choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, node, dialog } = await setup(page)
  await button(graph, "Connections · The Call → The Crossing · 2").click()
  const route = dialog.locator(".graph-link-option").filter({ hasText: "The Logbook" })
  await button(route, "Show both ends · Continue").click()
  const bar = graph.locator(".graph-trace")
  await expect(bar).toContainText("The Logbook")
  await expect(bar).toContainText("Footsteps Below")
  await expect(node("scene/log").locator(".traced")).toHaveCount(1)
  await expect(node("scene/answer").locator(".traced")).toHaveCount(0)
  await expect(graph.locator("g.traced")).toHaveCount(1)
  await button(bar, "Destination scene · 04 · Footsteps Below").click()
  await expect(node("scene/stairs")).toHaveClass(/current/)
  await button(bar, "Source scene · 03 · The Logbook").press("Space")
  await expect(node("scene/log")).toHaveClass(/current/)
  expect(await head()).toEqual(saved)
  await button(bar, "Edit choice · Continue").click()
  await dialog.getByLabel("Choice text").fill("Follow the footsteps")
  await button(dialog, "Save").click()
  await expect(bar).toContainText("Follow the footsteps")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await head()).revision).toBe(2)
  const after = await head()
  expect(after.scenes[2].choices[0].label).toBe("Follow the footsteps")
  expect(after.scenes[1]).toEqual(saved.scenes[1])
  await button(bar, "Clear connection highlight").click()
  await expect(bar).toHaveCount(0)
  await expect(graph.locator(".traced")).toHaveCount(0)
})

test("trace a cross-group choice while scoped, then return to the remembered local view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, node, dialog } = await setup(page)
  await button(node("group/call"), "Open · The Call").click()
  await button(graph, "Expand here · The lost ferry").click()
  await expect(node("scene/answer")).toBeVisible()
  await graph.locator(".graph-external").click()
  const link = dialog.locator(".graph-link-option").filter({ hasText: "A Familiar Voice" })
  await button(link, "Show both ends · Continue").click()
  const bar = graph.locator(".graph-trace")
  await expect(bar).toContainText("A Familiar Voice")
  await expect(bar).toContainText("Footsteps Below")
  await expect(node("scene/stairs")).toBeVisible()
  await expect(graph.locator(".graph-external")).toHaveCount(0)
  await button(graph, "Collapse all").click()
  await expect(bar).toHaveCount(0)
  await button(node("group/call"), "Open · The Call").click()
  await expect(node("scene/answer")).toBeVisible()
  await expect(node("group/verify")).toHaveCount(0)
  expect(await head()).toEqual(saved)
})

test("find by scene number, translated heading and hierarchy, preserve unrelated branches and use a narrow canvas", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[1].heading = "INT. CAFÉ DE LA GARE"
  p.scenes[1].productionNumber = "015B"
  const { saved, head, graph, node, dialog } = await setup(page, p)
  await button(graph, "Expand here · The Crossing").click()
  await button(graph, "Find scene on map").click()
  const filter = dialog.getByRole("textbox")
  const rows = dialog.locator(".graph-option")
  await filter.fill("the lost ferry")
  await expect(rows).toHaveCount(2)
  await filter.fill("#015B")
  await expect(rows).toHaveCount(1)
  await filter.fill("cafe de la gare")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("The Call / The lost ferry")
  await rows.first().press("Enter")
  await expect(node("scene/answer")).toHaveClass(/current/)
  await expect(node("scene/answer")).toContainText("#015B")
  await expect(node("scene/stairs")).toBeVisible()
  await button(graph, "Connections · A Familiar Voice → Footsteps Below · 1").click()
  await button(dialog, "Show both ends · Continue").click()
  for (const width of [1050, 760, 620, 470, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect
      .poll(() =>
        graph.evaluate((el) =>
          [el, ...el.querySelectorAll(".graph-scope,.graph-tools,.graph-trace,.graph-family")].every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
        ),
      )
      .toBe(true)
  }
  await button(graph, "Destination scene · 04 · Footsteps Below").click()
  await expect(node("scene/stairs")).toBeInViewport({ ratio: 0.98 })
  await button(graph, "Source scene · #015B · A Familiar Voice").click()
  await expect(node("scene/answer")).toBeInViewport({ ratio: 0.98 })
  await button(graph, "Find scene on map").click()
  await filter.fill("stairs")
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  await expect(node("scene/stairs")).toHaveClass(/current/)
  await expect(graph.locator(".graph-trace")).toHaveCount(0)
  expect(await head()).toEqual(saved)
})
