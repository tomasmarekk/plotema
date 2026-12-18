import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

const dialog = (page: Page) => page.getByRole("dialog")
const field = (page: Page) => dialog(page).getByRole("textbox", { name: "Go to" })

const side = (p: Page) => p.getByRole("complementary", { name: "References" })
const heading = (p: Page) => side(p).locator(".ref-heading h2")
const line = (p: Page, i: number) => p.locator(".manuscript textarea[id^='b-']").nth(i)
const refLine = (p: Page, i: number) => side(p).locator(".rsheet-line textarea").nth(i)
const tab = (p: Page, name: string) => side(p).getByRole("tab", { name, exact: true })
async function alongside(p: Page, query: string) {
  await p.keyboard.press("Control+g")
  await field(p).fill(query)
  await field(p).press("Control+Enter")
  await expect(dialog(p)).toHaveCount(0)
  await expect(side(p)).toBeVisible()
}
async function revision(p: Page, n: number) {
  await button(side(p), "Open a saved revision").click()
  await dialog(p)
    .locator(".ref-versions button")
    .filter({ hasText: "Revision " + n })
    .click()
  await expect(side(p).locator(".ref-current")).toContainText("Read only")
  await expect(side(p).locator(".ref-byline")).toBeVisible()
}

test("open reference tabs keep the active profile and scroll through a script round trip", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, example())
  await alongside(page, "#2")
  await alongside(page, "Mara Vale")
  await expect(heading(page)).toHaveText("Mara Vale")
  const scroll = side(page).locator(".reference-scroll")
  await scroll.evaluate((node) => { node.scrollTop = 122 })
  await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(122)
  const expand = "Switch to paged script"
  const compact = "Switch to full editor"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await button(page, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(122)
  await expect(side(page).getByRole("tab")).toHaveCount(2)
  await tab(page, "A Familiar Voice").click()
  await expect(heading(page)).toHaveText("A Familiar Voice")
})

test("a profile stays open while writing and retains its tab, selection and scroll", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  const input = line(page, 2)
  await input.focus()
  await input.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(3, 14))
  await alongside(page, "Mara Vale")
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect(tab(page, "Mara Vale").locator(".ellipsis")).toBeVisible()
  await expect(input).toBeFocused()
  expect(await input.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])).toEqual([
    3, 14,
  ])
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  const description = side(page).getByRole("textbox", { name: "Reference text · Description" })
  await description.fill("Searches for the ship each morning.")
  const scroll = side(page).locator(".reference-scroll")
  await scroll.evaluate((e) => {
    e.scrollTop = 122
  })
  await expect.poll(() => scroll.evaluate((e) => e.scrollTop)).toBe(122)
  await alongside(page, "#2")
  await expect(heading(page)).toHaveText("A Familiar Voice")
  await tab(page, "Mara Vale").click()
  await expect.poll(() => scroll.evaluate((e) => e.scrollTop)).toBe(122)
  await expect(description).toHaveValue("Searches for the ship each morning.")
  await alongside(page, "Mara Vale")
  await expect(side(page).getByRole("tab")).toHaveCount(2)
  await page.keyboard.press("Control+\\")
  await expect(side(page)).toHaveCount(0)
  await button(page, "Toggle split view").click()
  await expect(tab(page, "Mara Vale")).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Control+s")
  const get = () => invoke(page, "get", { id: original.id })
  await expect
    .poll(async () => (await get()).characters[0].description)
    .toBe("Searches for the ship each morning.")
  expect((await get()).scenes).toEqual(original.scenes)
})

test("both panes share undo and save without redirecting the main editor or approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  await line(page, 0).fill("Wind moves the glass.")
  await alongside(page, "#2")
  await expect(heading(page)).toHaveText("A Familiar Voice")
  await refLine(page, 1).fill("You came back.")
  await refLine(page, 1).press("Control+z")
  await expect(refLine(page, 1)).toHaveValue(original.scenes[1].blocks[1].text)
  await expect(line(page, 0)).toHaveValue("Wind moves the glass.")
  await expect(refLine(page, 1)).toBeFocused()
  await page.keyboard.press("Control+Shift+z")
  await expect(refLine(page, 1)).toHaveValue("You came back.")
  await expect(refLine(page, 1)).toBeFocused()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await button(side(page), "Swap views").click()
  await expect(page.locator(".scene-title")).toHaveText("A Familiar Voice")
  await expect(heading(page)).toHaveText("The Night Watch")
  await refLine(page, 2).fill("Did you hear the bell?")
  await refLine(page, 2).press("Control+Enter")
  await expect(dialog(page)).toHaveCount(0)
  await expect(line(page, 1)).toHaveValue("You came back.")
  await refLine(page, 2).press("Control+s")
  const saved = () => invoke(page, "get", { id: original.id })
  await expect.poll(async () => (await saved()).scenes[0].blocks[2].text).toBe("Did you hear the bell?")
  const { scenes } = await saved()
  expect(scenes[0].blocks[2].meta).toMatchObject({ status: "review", voice: "pickup" })
  expect(scenes[0].blocks[0].text).toBe("Wind moves the glass.")
  expect(scenes[1].blocks[1].text).toBe("You came back.")
  expect(scenes.slice(2)).toEqual(original.scenes.slice(2))
})

test("an older scene and its speaker use one saved revision while the draft remains live", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const old = await invoke(page, "save", { project: example() })
  old.characters[0].name = "Mara Grey"
  old.scenes[1].blocks[0].text = "What did I leave on shore?"
  const now = await enter(page, old)
  await alongside(page, "#2")
  await expect(refLine(page, 0)).toHaveValue("What did I leave on shore?")
  await revision(page, old.revision)
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await expect(side(page)).toContainText("What did you leave in my coat")
  await side(page).locator(".rsheet-actor").first().click()
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await button(side(page), "Open live draft").click()
  await expect(heading(page)).toHaveText("Mara Grey")
  await expect(side(page).getByRole("tab")).toHaveCount(4)
  await tab(page, "A Familiar Voice").click()
  await expect(refLine(page, 0)).toHaveValue("What did I leave on shore?")
  expect(await invoke(page, "get", { id: now.id })).toEqual(now)
})

test("a missing record in an older version does not borrow its new values", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const first = await invoke(page, "save", { project: example() })
  first.characters.push({
    id: "pilot",
    name: "Nia Forrester",
    description: "A keeper on the island.",
    color: "#7297d1",
  })
  await enter(page, first)
  await button(page, "Open alongside · Nia Forrester").click()
  await expect(heading(page)).toHaveText("Nia Forrester")
  await revision(page, first.revision)
  await expect(side(page)).toContainText("This record is missing from this version.")
  await expect(side(page)).not.toContainText("A keeper on the island.")
  await button(side(page), "Open live draft").click()
  await expect(heading(page)).toHaveText("Nia Forrester")
  await button(side(page), "Close reference").click()
  await expect(side(page)).toContainText("This record is missing")
  await button(side(page), "Close reference").click()
  await expect(side(page)).toHaveCount(0)
})

test("references resize and stack without losing selection or replacing the main view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await enter(page, example())
  await button(page, "Toggle split view").click()
  await button(side(page), "Add a reference").click()
  await field(page).fill("The Logbook")
  await field(page).press("Enter")
  await expect(heading(page)).toHaveText("The Logbook")
  const separator = page.getByRole("separator", { name: "References" })
  const width = Number(await separator.getAttribute("aria-valuenow"))
  await separator.press("ArrowRight")
  await expect(separator).toHaveAttribute("aria-valuenow", String(width - 12))
  await button(side(page), "Stack vertically").click()
  await expect(separator).toHaveAttribute("aria-orientation", "horizontal")
  await button(side(page), "Side by side").click()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(separator).toHaveAttribute("aria-orientation", "horizontal")
  await expect(heading(page)).toBeVisible()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  expect(await side(page).evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await page.setViewportSize({ width: 1480, height: 940 })
  await expect(separator).toHaveAttribute("aria-orientation", "vertical")
  await button(side(page), "Open in main view").click()
  await expect(page.locator(".scene-title")).toHaveText("The Logbook")
  await button(page, "Go back").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await page.locator(".workbench-bar").getByRole("tab", { name: "Timing", exact: true }).click()
  await page.setViewportSize({ width: 390, height: 700 })
  const monitor = page.locator(".tc-main")
  await expect(monitor).toBeVisible()
  expect(await monitor.evaluate((node) => node.clientHeight)).toBeGreaterThanOrEqual(135)
  await expect(page.locator(".tc-deck")).toHaveCSS("overflow-y", "auto")
  await expect(heading(page)).toHaveText("The Logbook")
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("opening a delayed reference keeps the manuscript and dock at their final width", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, example())
  const widths = () =>
    page
      .locator(".center-pane")
      .evaluate((center) =>
        [".page-scroll", ".graph-canvas"].map((selector) => center.querySelector(selector)!.clientWidth),
      )
  await expect(page.locator(".dock .graph-canvas")).toBeVisible()
  const before = await widths()
  // Sample every resize delivery. Checking only the endpoints misses a
  // brief expansion between removing the inspector and opening the sheet.
  const probe = await page.locator(".center-pane").evaluateHandle((center) => {
    const observed: number[] = []
    const watch = new ResizeObserver((entries) => {
      for (const entry of entries) observed.push(entry.target.clientWidth, Math.round(entry.contentRect.width))
    })
    watch.observe(center)
    return () => {
      watch.disconnect()
      return observed
    }
  })
  let resume!: () => void
  const ready = new Promise<void>((resolve) => (resume = resolve))
  await page.route("**/assets/References-*.js", async (route) => {
    await ready
    await route.continue()
  })
  let loading: number[]
  try {
    await page.keyboard.press("Control+g")
    await field(page).fill("#2")
    await Promise.all([page.waitForRequest("**/assets/References-*.js"), field(page).press("Control+Enter")])
    await expect(page.locator(".workspace-pair > .resizer")).toBeVisible()
    loading = await widths()
  } finally {
    resume()
  }
  await expect(side(page)).toBeVisible()
  expect(loading).not.toEqual(before)
  expect(await widths()).toEqual(loading)
  const observed = await probe.evaluate(async (read) => {
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    return read()
  })
  await probe.dispose()
  expect(observed).toContain(loading[0])
  expect(observed.filter((width) => width !== before[0] && width !== loading[0])).toEqual([])
})
