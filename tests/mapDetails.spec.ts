import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import { makeBlock, makeChoice, type Project } from "../src/model"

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
  // A late canvas resize can move the button between pointer down and up.
  const [positions] = await Promise.all([
    graph.evaluate(async (el) => {
      const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))
      const top = () =>
        el.querySelector('[data-scene="group/call"] .graph-heading')?.getBoundingClientRect().top
      const deadline = performance.now() + 5000
      while (el.querySelector(".graph-trace")) {
        if (performance.now() > deadline) throw Error("The route bar did not close")
        await nextFrame()
      }
      const first = top()
      await nextFrame()
      await nextFrame()
      return [first, top()]
    }),
    button(graph, "Collapse all").click(),
  ])
  await expect(bar).toHaveCount(0)
  expect(positions[0]).toBeDefined()
  expect(Math.abs(positions[0]! - positions[1]!)).toBeLessThan(1)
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

test("isolate one scene without inventing endings or saving cropped choices", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { saved, head, graph, node, dialog, group } = await setup(page)
  await group.click()
  const toggle = button(graph, "Direct connections")
  await toggle.click()
  await expect(graph.locator(".graph-node")).toHaveCount(3)
  await expect(graph.locator(".graph-end")).toHaveCount(0)
  await button(graph, "More connections 1 · The Logbook").click()
  await expect(node("log")).toHaveClass(/current/)
  await expect(node("answer")).toHaveCount(0)
  await expect(node("watch").locator(".graph-choice")).toHaveCount(1)
  const choice = node("watch").locator(".graph-choice")
  const wording = "Check the logbook Sets manifest · Evidence ← Logbook"
  await expect(choice).toHaveText(wording)
  await expect(choice).toHaveAccessibleName("Edit choice · " + wording + " → The Logbook")
  await expect(node("watch").locator(".graph-more")).toContainText("1")
  await expect(node("stairs").locator(".graph-more")).toBeVisible()
  expect(await head()).toEqual(saved)
  await node("watch").locator(".graph-choice").click()
  await expect(dialog.getByLabel("Choice text")).toHaveValue("Check the logbook")
  await dialog.getByLabel("Choice text").fill("Consult the register")
  await button(dialog, "Save").click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await head()).revision).toBe(2)
  const after = await head()
  expect(after.scenes[0].choices).toEqual([
    saved.scenes[0].choices[0],
    { ...saved.scenes[0].choices[1], label: "Consult the register" },
  ])
  await toggle.click()
  await expect(node("watch").locator(".graph-choice")).toHaveCount(2)
})

test("direct connections keep scene IDs, rules and hidden routes across both storage transitions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { graph, group, saved, head } = await setup(page)
  const transitions: string[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const { action } = request.postDataJSON()
    if (["expandScript", "copyScript", "compactScript"].includes(action)) transitions.push(action)
  })
  await group.click()
  await button(graph, "Direct connections").click()
  const labels = (root: typeof graph) =>
    root.locator(".graph-node").evaluateAll((nodes) =>
      nodes.map((node) => ({
        id: node.getAttribute("data-scene"),
        title: node.querySelector(".graph-name")?.getAttribute("aria-label"),
        choices: Array.from(node.querySelectorAll(".graph-choice"), (c) => c.getAttribute("aria-label")),
        more: node.querySelector(".graph-more")?.getAttribute("aria-label"),
      })),
    )
  await expect(graph.locator(".graph-node")).toHaveCount(3)
  const before = await labels(graph)
  await button(page, "File").click()
  const expand = "Switch to paged script"
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const reader = page.locator(".script-browser")
  await expect(reader.locator(".pg-head")).toContainText("Revision 2")
  await button(reader, "Story map").click()
  const map = page.locator(".script-map")
  await expect(map.locator(".graph-node")).toHaveCount(3)
  expect(await labels(map)).toEqual(before)
  await button(map, "More connections 1 · The Logbook").click()
  await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "log")
  await map.locator('[data-scene="watch"] .graph-choice').click()
  const edit = page.locator(".pc-dialog")
  await expect(edit.getByLabel("Choice text")).toHaveValue("Check the logbook")
  await edit.getByLabel("Choice text").fill("Consult the register")
  await button(edit, "Save").click()
  await expect(map.locator('[data-scene="watch"] .graph-choice')).toContainText("Consult the register")
  await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "log")
  await button(map, "Close").click()
  await expect(reader.locator(".pg-head")).toContainText("Revision 3")
  const compact = "Switch to full editor"
  await button(reader, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(reader).toHaveCount(0)
  const after = await head()
  expect(after.id).toBe(saved.id)
  expect(after.revision).toBe(4)
  saved.scenes[0].choices[1].label = "Consult the register"
  expect(after.scenes).toEqual(saved.scenes)
  expect(after.variables).toEqual(saved.variables)
  expect(transitions).toEqual(["expandScript", "compactScript"])
})

test("direct connections use a temporary layout and preserve the map viewport on exit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, node } = await setup(page)
  await button(graph, "Expand here · The Call").click()
  const world = graph.locator(".graph-world")
  const transform = () => world.evaluate((el) => el.style.transform)
  const initial = await transform()
  const toggle = button(graph, "Direct connections")
  await toggle.click()
  await expect(graph.locator(".graph-node")).toHaveCount(2)
  await expect(node("group/verify").locator(".graph-more")).toHaveText("More connections 1")
  const grip = node("group/verify").locator("[data-grip]")
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x + 25, box.y + 13)
  await page.mouse.down()
  await page.mouse.move(box.x + 30, box.y + 85, { steps: 10 })
  await page.mouse.up()
  await expect.poll(async () => (await grip.boundingBox())!.y - box.y).toBeCloseTo(72, 0)
  await toggle.click()
  await expect(graph.locator(".graph-node")).toHaveCount(4)
  await expect.poll(transform).toEqual(initial)
  await toggle.click()
  await expect.poll(async () => (await grip.boundingBox())!.y).toBeCloseTo(box.y, 0)
  await button(node("group/verify"), "More connections 1 · The lost ferry").click()
  await expect(node("group/verify")).toHaveClass(/current/)
  await expect(node("group/crossing")).toBeVisible()
  await expect(node("group/aftermath")).toHaveCount(0)
  expect(await head()).toEqual(saved)
})

test("keep an open script in view when isolating a distant scene on the full map", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, group, node } = await setup(page)
  await button(graph, "Find scene on map").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill("Footsteps Below")
  await modal.locator(".graph-option").click()
  await group.click()
  const panel = node("stairs").locator(".graph-script")
  await button(graph, "Script · Footsteps Below").click()
  await expect(panel).toBeInViewport({ ratio: 0.98 })
  await button(graph, "Direct connections").click()
  await expect(panel).toBeInViewport({ ratio: 0.98 })
  await expect(panel).toContainText("A key scrapes")
  await button(graph, "Direct connections").click()
  await expect(panel).toBeInViewport({ ratio: 0.98 })
  expect(await head()).toEqual(saved)
})

test("page a long full-editor card, append a line and keep its place when switching to read mode", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const sample = example()
  const scene = sample.scenes.find((s) => s.id === "stairs")!
  while (scene.blocks.length < 64) scene.blocks.push(makeBlock("action", "Checkpoint " + scene.blocks.length))
  const { graph, group, node, head } = await setup(page, sample)
  await button(graph, "Find scene on map").click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("textbox").fill("Footsteps Below")
  await modal.locator(".graph-option").click()
  await group.click()
  const panel = node("stairs").locator(".graph-script")
  await button(graph, "Script · Footsteps Below").click()
  await expect(panel.locator(".graph-block")).toHaveCount(32)
  await button(panel, "Lines · 33–64").click()
  await expect(panel).toContainText("Checkpoint 63")
  await button(panel, "Edit").click()
  await expect(panel.getByLabel("Action 64", { exact: true })).toHaveValue("Checkpoint 63")
  await button(panel, "Add · Action").click()
  const line = panel.getByLabel("Action 65", { exact: true })
  await expect(line).toBeFocused()
  await line.fill("A new signal.")
  await button(panel, "Read").click()
  await expect(panel).toContainText("65–65 / 65")
  await expect(panel).toContainText("A new signal.")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await head()).scenes.find((s) => s.id === "stairs")?.blocks[64]?.text)
    .toBe("A new signal.")
})

test("pan a tall map card and edit a conditional choice at the end of its outgoing links", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const sample = example()
  const source = sample.scenes.find((s) => s.id === "answer")!
  source.choices = Array.from({ length: 201 }, (_, i) =>
    makeChoice("stairs", "Reply " + (i + 1), "", i % 2 === 0 ? "contact" : ""),
  )
  const { saved, head, graph, node, dialog, group } = await setup(page, sample)
  await group.click()
  const canvas = graph.locator(".graph-canvas")
  const rows = node("answer").locator(".graph-choice")
  const last = rows.filter({ hasText: "Reply 201" })
  await expect(rows.filter({ hasText: "Reply 101" })).toBeInViewport()
  expect(await rows.count()).toBeLessThan(48)
  await expect(last).toHaveCount(0)
  await canvas.press("0")
  await expect(rows).toHaveCount(0)
  await canvas.press("Home")
  for (let i = 0; i < 18; i++) await canvas.press("Shift+ArrowDown")
  await expect(last).toBeInViewport({ ratio: 0.9 })
  expect(await rows.count()).toBeLessThan(48)
  const wire = graph.locator(".graph-hit").filter({ hasText: "Reply 201 →" })
  const port = await wire.evaluate((el) => {
    const path = el as SVGPathElement
    return path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!).y
  })
  const center = await last.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return box.y + box.height / 2
  })
  expect(Math.abs(center - port)).toBeLessThan(1.5)
  await last.click()
  await expect(dialog.getByLabel("Choice text")).toHaveValue("Reply 201")
  await dialog.getByLabel("Choice text").fill("Report the call")
  await button(dialog, "Save").click()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await head()).revision).toBe(2)
  const expected = saved.scenes.find((s) => s.id === "answer")!.choices
  expected[200].label = "Report the call"
  expect((await head()).scenes.find((s) => s.id === "answer")!.choices).toEqual(expected)
})

test("fit preserves readable targets, card placement and keyboard return from scene detail", async ({
  page,
  signIn,
}) => {
  await page.setViewportSize({ width: 1440, height: 940 })
  await signIn(page, "editor")
  const { graph, group, node, saved, head, dialog } = await setup(page)
  await group.click()
  const transform = () => graph.locator(".graph-world").evaluate((el) => (el as HTMLElement).style.transform)
  const targets = async () => {
    const controls = graph.locator(".graph-node button")
    await expect(controls.first()).toBeVisible()
    const smallest = await controls.evaluateAll((buttons) =>
      Math.min(
        ...buttons.map((b) => {
          const { width, height } = b.getBoundingClientRect()
          return Math.min(width, height)
        }),
      ),
    )
    expect(smallest).toBeGreaterThanOrEqual(24)
  }
  await button(graph, "Fit to view").click()
  await targets()
  const fitted = await transform()
  const card = node("answer").getByRole("button")
  await expect(card).toHaveCount(1)
  await expect(card).toHaveAccessibleName(/02 A Familiar Voice/)
  const placement = () => node("answer").boundingBox()
  const box = (await placement())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y - 24, { steps: 6 })
  await page.mouse.up()
  await expect(node("watch")).toHaveClass(/current/)
  expect(await transform()).toBe(fitted)
  const moved = (await placement())!
  expect(Math.abs(moved.x - box.x - 40)).toBeLessThan(1)
  await card.press("Enter")
  const header = button(graph, "02 A Familiar Voice")
  await expect(header).toBeFocused()
  await expect(node("answer").locator(".graph-choice")).toBeInViewport()
  await targets()
  await page.keyboard.press("Escape")
  await expect(card).toBeFocused()
  expect(await transform()).toBe(fitted)
  expect(await placement()).toEqual(moved)
  await button(graph, "Link scenes").click()
  await node("log").getByRole("button").click()
  await expect(dialog.getByLabel("Choice text")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  expect(await transform()).toBe(fitted)
  await card.click()
  await button(graph, "Back · Story map").click()
  expect(await transform()).toBe(fitted)
  await group.click()
  await graph.locator(".graph-canvas").press("Home")
  await button(graph, "Zoom out").click()
  await targets()
  await node("group/call").getByRole("button").click()
  await expect(button(graph, "Expand here · The Call")).toBeInViewport()
  expect(await head()).toEqual(saved)
})

test("long titles keep scene and production numbers legible in both map sizes", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const sample = example()
  sample.scenes[0].title = "The light on the far side of the flooded quarry"
  sample.scenes[1].title = "A message from the lighthouse across the water"
  sample.scenes[1].productionNumber = "015B"
  const { saved, group, tab } = await setup(page, sample)
  await group.click()
  for (const compact of [false, true]) {
    if (compact) await tab("Script").click()
    const graph = page.locator(compact ? ".dock .story-graph.compact" : ".story-graph:not(.compact)")
    for (const [i, number] of ["01", "#015B"].entries()) {
      const header = button(graph, number + " " + saved.scenes[i].title)
      const index = header.locator(".graph-index")
      await expect(index).toHaveText(number)
      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => index.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      expect(await header.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      await expect(header.locator(".ellipsis")).toHaveAttribute("title", saved.scenes[i].title)
    }
  }
})

for (const compact of [false, true]) {
  test(`keyboard focus stays in view on the ${compact ? "docked" : "full"} map without changing the scene`, async ({
    page,
    signIn,
  }) => {
    await page.setViewportSize({ width: 1440, height: 940 })
    await signIn(page, "editor")
    const { saved, head, group, tab } = await setup(page)
    await group.click()
    if (compact) await tab("Script").click()
    const graph = page.locator(compact ? ".dock .story-graph.compact" : ".story-graph:not(.compact)")
    const canvas = graph.locator(".graph-canvas")
    const selected = graph.locator(".graph-node.current")
    const zoom = graph.locator(".graph-scale")
    await expect(selected).toHaveAttribute("data-scene", saved.scenes[0].id)
    const original = await zoom.innerText()
    await canvas.focus()
    // The map mounts cards just beyond the viewport. Reach one by tabbing
    // through the visible scenes, then return to the preceding control.
    const distant = button(graph, "05 The Reef")
    const focus = graph.locator(".graph-node :focus")
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab")
      await expect(focus).toBeInViewport({ ratio: 0.99 })
      if ((await focus.getAttribute("aria-label")) === "05 The Reef") break
    }
    await expect(distant).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(focus).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press("Tab")
    await expect(distant).toBeFocused()
    await expect(zoom).toHaveText(original)
    await expect(selected).toHaveAttribute("data-scene", saved.scenes[0].id)
    expect((await head()).revision).toBe(saved.revision)
  })
}

test("tabbing to a scene under the minimap brings its heading above the overlay", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { graph, group } = await setup(page)
  await group.click()
  const canvas = graph.locator(".graph-canvas")
  const heading = graph.locator(".graph-node.current .graph-name")
  await canvas.press("Home")
  await expect(heading).toBeInViewport({ ratio: 0.99 })
  const steps = await heading.evaluate((el) => {
    const a = el.getBoundingClientRect()
    const b = el.closest(".story-graph")!.querySelector(".graph-mini")!.getBoundingClientRect()
    const step = 60
    return [
      Math.round((b.x + b.width / 2 - (a.x + a.width / 2)) / step),
      Math.round((b.y + b.height / 2 - (a.y + a.height / 2)) / step),
    ]
  })
  for (let i = 0; i < steps[0]; i++) await canvas.press("ArrowLeft")
  for (let i = 0; i < steps[1]; i++) await canvas.press("ArrowUp")
  const underMap = () =>
    heading.evaluate((el) => {
      const a = el.getBoundingClientRect()
      const b = el.closest(".story-graph")!.querySelector(".graph-mini")!.getBoundingClientRect()
      return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
    })
  await expect.poll(underMap).toBe(true)
  await page.keyboard.press("Tab")
  await expect(heading).toBeFocused()
  await expect.poll(underMap).toBe(false)
  await expect(heading).toBeInViewport({ ratio: 0.99 })
})

test("group layouts and exact crossing choices survive both storage transitions in place", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head, graph, node, tab } = await setup(page)
  const connection = "Connections · The Call → The Crossing · 2"
  const tile = node("group/call")
  const grip = tile.locator("[data-grip]")
  const position = () => tile.evaluate((el) => [el.style.left, el.style.top])
  const move = async (delta: number) => {
    const before = await position()
    const box = (await grip.boundingBox())!
    await page.mouse.move(box.x + 25, box.y + 13)
    await page.mouse.down()
    await page.mouse.move(box.x + 25, box.y + 13 + delta, { steps: 8 })
    await page.mouse.up()
    await expect.poll(position).not.toEqual(before)
    return position()
  }
  await expect(button(graph, connection)).toBeVisible()
  const full = await move(52)
  await button(page, "File").click()
  const expand = "Switch to paged script"
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  const reader = page.locator(".script-browser")
  await expect(reader.locator(".pg-head")).toContainText("Revision 2")
  await button(reader, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Group view").press("Enter")
  await expect(map.locator(".graph-node")).toHaveCount(3)
  await expect(button(map, connection)).toBeVisible()
  expect(await position()).toEqual(full)
  const paged = await move(36)
  await button(tile, "Open · The Call").click()
  await expect(node("group/verify")).toBeVisible()
  await map.locator(".graph-external").click()
  const option = page.locator(".graph-link-option").filter({ hasText: "The Logbook" })
  await expect(option).toContainText("Footsteps Below")
  await page.keyboard.press("Escape")
  await expect(option).toHaveCount(0)
  await button(node("group/verify"), "Open · The lost ferry").click()
  await expect(node("log")).toBeVisible()
  await button(node("log"), "Open · The Logbook").click()
  await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "log")
  for (const id of ["log", "group/verify", "group/call"]) {
    await button(map, "Back").click()
    await expect(node(id)).toHaveClass(/current/)
  }
  expect(await position()).toEqual(paged)
  await button(map, connection).click()
  await button(option, "Edit choice · Continue").click()
  const edit = page.locator(".pc-dialog")
  await edit.getByLabel("Choice text").fill("Follow the footsteps")
  await button(edit, "Save").click()
  await expect(edit).toHaveCount(0)
  await expect(button(map, connection)).toBeVisible()
  expect(await position()).toEqual(paged)
  await button(map, "Close").click()
  await expect(reader.locator(".pg-head")).toContainText("Revision 3")
  const compact = "Switch to full editor"
  await button(reader, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(reader).toHaveCount(0)
  await tab("Story map").click()
  if ((await button(graph, "Group view").getAttribute("aria-pressed")) !== "true")
    await button(graph, "Group view").click()
  await expect(tile).toBeVisible()
  expect(await position()).toEqual(paged)
  const after = await head()
  expect(after.id).toBe(saved.id)
  expect(after.revision).toBe(4)
  saved.scenes[2].choices[0].label = "Follow the footsteps"
  expect(after.scenes).toEqual(saved.scenes)
  expect(after.outline).toEqual(saved.outline)
})
