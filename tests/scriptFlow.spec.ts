import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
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
const pane = (page: Page) => script(page).locator(".page-scroll")
const active = (page: Page) => script(page).locator(".manuscript")
const line = (page: Page, id: string) => script(page).locator("#b-" + id)
const head = (page: Page) => active(page).locator(".slug")
async function mode(page: Page, name: string) {
  await button(script(page), "Script view").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
async function start(page: Page, n = 4) {
  const p = makeProject("The arrivals", "Platform")
  p.scenes = Array.from({ length: n }, (_, i) => ({
    ...makeScene("Stop " + (i + 1)),
    id: "scene-" + i,
    heading: "EXT. PLATFORM " + (i + 1) + " - DAY",
    blocks: [
      { ...makeBlock("action", "A whistle sounds near the tracks."), id: "a" + i },
      { ...makeBlock("dialogue", "We should be leaving."), id: "b" + i },
    ],
  }))
  p.scenes[1].blocks[1].meta = { voice: "recorded", status: "final" }
  p.scenes[2].blocks = []
  p.scenes[0].section = p.scenes[1].section = p.scenes[2].section = "On the train"
  const saved = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(active(page).locator(".scene-title")).toHaveText("Stop 1")
  return saved
}

test("edit the next scene in place, keep its selection and undo two scenes separately", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await start(page)
  await mode(page, "Continuous script")
  const a = line(page, "a0")
  const b = line(page, "b1")
  await a.fill("Smoke.")
  await b.scrollIntoViewIfNeeded()
  const original = await b.elementHandle()
  const top = (await b.boundingBox())!.y
  await b.click({ position: { x: 24, y: 9 } })
  await expect(active(page)).toHaveAttribute("data-scene", "scene-1")
  await expect(b).toBeFocused()
  expect(await original!.evaluate((el) => el === document.activeElement)).toBe(true)
  expect(Math.abs((await b.boundingBox())!.y - top)).toBeLessThan(3)
  await page.keyboard.press("Control+a")
  await page.keyboard.insertText("We stay.")
  await expect(b).toHaveValue("We stay.")
  await page.keyboard.press("Control+z")
  await expect(b).toHaveValue("We should be leaving.")
  await expect(a).toHaveValue("Smoke.")
  await page.keyboard.press("Control+z")
  await expect(a).toHaveValue("A whistle sounds near the tracks.")
  await b.fill("The tickets are gone.")
  await page.keyboard.press("Control+s")
  const get = () => request(page, "get", { id: s.id })
  await expect.poll(async () => (await get()).scenes[1].blocks[1].text).toBe("The tickets are gone.")
  const saved = await get()
  expect(saved.scenes[0].blocks[0].text).toBe("A whistle sounds near the tracks.")
  expect(saved.scenes[1].blocks[1].meta?.voice).toBe("pickup")
  await expect(script(page).locator(".flow-here")).toContainText("Stop 2")
})

test("cross scene headings in both directions, including empty scenes, without changing story order", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await start(page)
  await mode(page, "Top-level group")
  const bar = script(page).locator(".flow-bar")
  await expect(bar).toContainText("On the train")
  await expect(bar).toContainText("1 / 3")
  await line(page, "b0").press("End")
  await page.keyboard.press("ArrowDown")
  await expect(head(page)).toBeFocused()
  await expect(head(page)).toHaveValue("EXT. PLATFORM 2 - DAY")
  await page.keyboard.press("ArrowUp")
  await expect(line(page, "b0")).toBeFocused()
  await page.keyboard.press("Alt+PageDown")
  await expect(head(page)).toHaveValue("EXT. PLATFORM 2 - DAY")
  await head(page).press("End")
  await page.keyboard.press("ArrowDown")
  await expect(line(page, "a1")).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(head(page)).toBeFocused()
  await button(bar, "Next scene").click()
  await expect(head(page)).toHaveValue("EXT. PLATFORM 3 - DAY")
  await expect(button(bar, "Next scene")).toBeDisabled()
  await expect(script(page).locator('[data-scene="scene-3"]')).toHaveCount(0)
  await head(page).press("ArrowUp")
  await expect(line(page, "b1")).toBeFocused()
  expect((await request(page, "get", { id: s.id })).revision).toBe(s.revision)
  await mode(page, "One scene")
  await expect(script(page).locator(".flow-bar")).toHaveCount(0)
  await expect(active(page)).toHaveAttribute("data-scene", "scene-1")
})

test("scroll past distant scenes without changing the active paragraph or mounting the entire project", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const s = await start(page, 160)
  await mode(page, "Continuous script")
  const first = line(page, "b0")
  await first.focus()
  await first.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 8))
  const scroll = () => pane(page).evaluate((el) => (el.scrollTop = el.scrollHeight))
  await scroll()
  await expect(line(page, "b159")).toBeVisible()
  await expect(first).toBeFocused()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-0")
  expect(await script(page).locator(".flow-page").count()).toBeLessThan(16)
  await button(script(page), "Return to the active paragraph").click()
  await expect(first).toBeInViewport()
  await expect(first).toBeFocused()
  expect(await first.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
    3, 8,
  ])
  await scroll()
  await line(page, "a159").click()
  await expect(active(page)).toHaveAttribute("data-scene", "scene-159")
  await expect(line(page, "a159")).toBeFocused()
  await expect(script(page).locator(".flow-index")).toHaveText("160 / 160")
  // The dialog must not restore focus into the previous scene after a jump.
  await page.keyboard.press("Control+g")
  const goTo = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await goTo.fill("#1")
  await goTo.press("Enter")
  await expect(goTo).toBeHidden()
  await expect(line(page, "a0")).toBeInViewport()
  await expect(line(page, "a159")).toHaveCount(0)
  await expect(active(page)).toHaveAttribute("data-scene", "scene-0")
  expect((await request(page, "get", { id: s.id })).revision).toBe(s.revision)
})
test("preserve backward selections when switching scope and return to the last scene heading", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await start(page)
  const first = line(page, "b0")
  await first.focus()
  await first.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 7, "backward"))
  for (const view of ["Continuous script", "Top-level group", "One scene", "Continuous script"]) {
    await mode(page, view)
    expect(
      await first.evaluate((node: HTMLTextAreaElement) => [
        node.selectionStart,
        node.selectionEnd,
        node.selectionDirection,
      ]),
    ).toEqual([2, 7, "backward"])
    await expect(first).toBeInViewport()
  }
  const heading = script(page).locator('[data-scene="scene-1"] textarea').first()
  await heading.click()
  await head(page).press("End")
  await page.keyboard.insertText(" ONE")
  await pane(page).evaluate((el) => (el.scrollTop = 0))
  await button(script(page), "Return to the active paragraph").click()
  await expect(head(page)).toBeFocused()
  await expect(head(page)).toHaveValue("EXT. PLATFORM 2 - DAY ONE")
})

test("closing the vocabulary after switching scenes keeps the correct typing destination", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await start(page)
  await mode(page, "Continuous script")
  await line(page, "a0").click()
  await line(page, "a1").click()
  await button(script(page), "Writing suggestions").click()
  await page.getByRole("menuitem", { name: "Writing vocabulary", exact: true }).click()
  const vocab = page.getByRole("dialog", { name: "Writing vocabulary" })
  await button(vocab, "Close").click()
  await expect(vocab).toBeHidden()
  await expect(line(page, "a1")).toBeFocused()
  await page.keyboard.press("End")
  await page.keyboard.insertText(" Hush.")
  await expect(line(page, "a0")).toHaveValue("A whistle sounds near the tracks.")
  await expect(line(page, "a1")).toHaveValue("A whistle sounds near the tracks. Hush.")
})

test("the scene arrows keep the new heading visible when the previous scene collapses its choices", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await mode(page, "Continuous script")
  await page.keyboard.press("Control+j")
  const bar = script(page).locator(".flow-bar")
  for (const [direction, index] of [
    ["Next scene", 1],
    ["Next scene", 2],
    ["Previous scene", 1],
    ["Previous scene", 0],
  ] as const) {
    await button(bar, direction).click()
    await expect(active(page)).toHaveAttribute("data-scene", project.scenes[index].id)
    await expect(head(page)).toBeFocused()
    // Neighbouring scenes replace spacers and change height after the first paint.
    await head(page).evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    await expect(head(page)).toBeInViewport({ ratio: 0.9 })
  }
})
