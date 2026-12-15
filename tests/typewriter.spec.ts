import { expect, type Locator, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

const marker = "constellation"
const passage =
  "Aboard the night ferry, the crew saw only water. ".repeat(120) +
  marker +
  " on the horizon. " +
  "A dim glow. ".repeat(44)

async function prepare(page: Page) {
  const project = makeProject("Night ferry", "First watch")
  project.characters = [{ id: "ada", name: "Ada Byrne", color: "#77acbf", description: "" }]
  const block = makeBlock("dialogue", passage, "ada")
  block.emphasis = [{ start: 0, end: 6, bold: true, italic: true }]
  project.scenes[0].blocks = [block]
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "save", payload: { project } },
  })
  expect(response.status()).toBe(200)
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const pane = page.locator(".script-pane .page-scroll")
  const input = pane.locator(".manuscript #b-" + block.id)
  await expect(input).toHaveValue(passage)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  return { pane, input }
}

async function mode(page: Page, typewriter: "middle" | "upper" | "off") {
  await page.addInitScript((typewriter) => {
    localStorage.setItem("preferences", JSON.stringify({ typewriter, writing: "manual" }))
  }, typewriter)
}

// Measure the actual formatted glyphs. The textarea as a whole is many
// screens tall and can intersect the viewport while this word is offscreen.
function position(input: Locator) {
  return input.evaluate((node: HTMLTextAreaElement, token) => {
    const pane = node.closest<HTMLElement>(".page-scroll")!
    const mirror = node.parentElement!.querySelector(".emphasis-text")!
    const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const current = walker.currentNode
      const start = current.textContent!.indexOf(token)
      if (start < 0) continue
      const range = document.createRange()
      range.setStart(current, start + 2)
      range.setEnd(current, start + 3)
      const box = range.getBoundingClientRect()
      return (box.top + box.height / 2 - pane.getBoundingClientRect().top) / pane.clientHeight
    }
    throw new Error("Missing styled passage")
  }, marker)
}

const scroll = (pane: Locator) => pane.evaluate((node) => node.scrollTop)
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      ),
  )

for (const [setting, fraction] of [
  ["middle", 0.5],
  ["upper", 1 / 3],
] as const) {
  test(`follow the active wrapped line in ${setting} mode and leave a manual scroll alone`, async ({
    page,
    signIn,
  }) => {
    await mode(page, setting)
    await signIn(page, "editor")
    const { pane, input } = await prepare(page)
    await input.evaluate(
      (node: HTMLTextAreaElement, offset) => {
        node.focus({ preventScroll: true })
        node.setSelectionRange(offset, offset)
      },
      passage.indexOf(marker) + 2,
    )
    const centered = () =>
      expect.poll(async () => Math.abs((await position(input)) - fraction)).toBeLessThan(0.055)
    await centered()
    await page.keyboard.press("ArrowRight")
    // Both offsets are on the same visual row. Let the ArrowRight frame
    // finish before asserting the effect of scrolling without a wheel event.
    await settle(page)
    await centered()
    await pane.evaluate((node) => {
      node.scrollTop = 0
    })
    await settle(page)
    expect(await scroll(pane)).toBe(0)
    await expect(input).toBeFocused()
    await page.keyboard.press("ArrowLeft")
    await centered()
    // A real wheel gesture takes priority, even with a navigation key pending.
    const area = (await pane.boundingBox())!
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
    await page.keyboard.press("ArrowRight")
    await page.mouse.wheel(0, -850)
    await expect.poll(() => position(input)).toBeGreaterThan(1)
    await settle(page)
    expect(await position(input)).toBeGreaterThan(1)
    await page.keyboard.press("ArrowLeft")
    await centered()
    await page.setViewportSize({ width: 760, height: 720 })
    await centered()
    await page.keyboard.press("Control+End")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.insertText("A final light.")
    await expect(input).toHaveValue(passage + "\nA final light.")
    await expect
      .poll(async () =>
        Math.abs(
          (await input.evaluate((node) => {
            const pane = node.closest<HTMLElement>(".page-scroll")!
            return (
              (node.getBoundingClientRect().bottom -
                parseFloat(getComputedStyle(node).lineHeight) / 2 -
                pane.getBoundingClientRect().top) /
              pane.clientHeight
            )
          })) - fraction,
        ),
      )
      .toBeLessThan(0.055)
  })
}

test("off mode reveals an offscreen match and leaves a visible caret where it is", async ({
  page,
  signIn,
}) => {
  await mode(page, "off")
  await signIn(page, "editor")
  const { pane, input } = await prepare(page)
  await input.evaluate((node: HTMLTextAreaElement, offset) => {
    node.focus({ preventScroll: true })
    node.setSelectionRange(offset, offset + 3)
    node.scrollIntoView({ block: "center" })
  }, passage.indexOf(marker))
  await expect.poll(async () => Math.abs((await position(input)) - 0.5)).toBeLessThan(0.5)
  await pane.evaluate((node) => {
    node.scrollTop += node.clientHeight / 4
  })
  await settle(page)
  const prior = await scroll(pane)
  await page.keyboard.press("ArrowRight")
  await settle(page)
  expect(await scroll(pane)).toBeCloseTo(prior, 0)
  await expect(input).toBeFocused()
})

test("a click and IME composition do not recenter the manuscript until composition ends", async ({
  page,
  signIn,
}) => {
  await mode(page, "middle")
  await signIn(page, "editor")
  const { pane, input } = await prepare(page)
  await pane.evaluate((node) => {
    node.scrollTop = node.scrollHeight / 2
  })
  await settle(page)
  const prior = await scroll(pane)
  const area = (await pane.boundingBox())!
  await page.mouse.click(area.x + area.width / 2, area.y + area.height * 0.25)
  await expect(input).toBeFocused()
  await settle(page)
  expect(await scroll(pane)).toBeCloseTo(prior, 0)
  await input.dispatchEvent("compositionstart")
  await input.evaluate(
    (node: HTMLTextAreaElement, offset) => {
      node.setSelectionRange(offset, offset)
      node.closest(".page-scroll")!.scrollTop = 0
    },
    passage.indexOf(marker) + 2,
  )
  await settle(page)
  expect(await scroll(pane)).toBe(0)
  await input.dispatchEvent("compositionend")
  await expect.poll(async () => Math.abs((await position(input)) - 0.5)).toBeLessThan(0.055)
  await expect(input).toBeFocused()
})
