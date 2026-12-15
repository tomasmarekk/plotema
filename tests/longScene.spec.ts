import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { button, test, users } from "./accountServer"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function command(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
const input = (page: Page, line: number) => page.locator("#b-long-" + line)
async function open(page: Page, count: number) {
  const p = example()
  p.scenes[0].blocks = Array.from({ length: count }, (_, i) => ({
    id: "long-" + (i + 1),
    kind: "dialogue" as const,
    speaker: i % 2 ? "mara" : "eli",
    text: "Radio transmission " + (i + 1) + ". " + "A distant sound. ".repeat(i % 7),
  }))
  const saved = await command(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(input(page, 1)).toBeVisible()
  return saved
}
async function jump(page: Page, line: number) {
  await page.keyboard.press("Control+g")
  const query = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await query.fill("long-" + line)
  await query.press("Enter")
  await expect(input(page, line)).toBeFocused()
  await expect(input(page, line)).toBeInViewport()
}

test("a long scene keeps keyboard selections, reaches distant lines and mounts only nearby editors", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await open(page, 1500)
  const rows = page.locator(".manuscript .paragraph")
  await expect.poll(() => rows.count()).toBeLessThan(110)
  await expect(input(page, 1200)).toHaveCount(0)
  await jump(page, 1200)
  const a = input(page, 1200),
    b = input(page, 1201)
  await a.press("Control+End")
  await a.press("ArrowDown")
  await expect(b).toBeFocused()
  await b.press("Control+Home")
  await b.press("ArrowUp")
  await expect(a).toBeFocused()
  await a.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(3, 10, "backward"))
  await page.locator(".page-scroll").evaluate((el) => {
    el.scrollTop = 0
  })
  await expect(input(page, 1)).toBeInViewport()
  await expect(a).toBeFocused()
  expect(
    await a.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd, e.selectionDirection]),
  ).toEqual([3, 10, "backward"])
  await page.setViewportSize({ width: 800, height: 720 })
  await page.locator(".page-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(input(page, 1500)).toBeAttached()
  await input(page, 1500).fill("Close the channel.")
  await page.keyboard.press("Control+s")
  const saved = () => command(page, "get", { id: original.id })
  await expect.poll(async () => (await saved()).scenes[0].blocks[1499].text).toBe("Close the channel.")
  await expect.poll(() => rows.count()).toBeLessThan(110)
  await page.keyboard.press("Control+z")
  await expect(input(page, 1500)).toHaveValue(original.scenes[0].blocks[1499].text)
})

test("enter and backspace traverse the window boundary and preserve every other paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await open(page, 96)
  await jump(page, 96)
  await input(page, 96).press("Control+End")
  await input(page, 96).press("Enter")
  const inserted = page.locator(".manuscript").getByRole("textbox", { name: "Dialogue 97", exact: true })
  await expect(inserted).toBeFocused()
  await expect(inserted).toHaveValue("")
  await inserted.press("Backspace")
  await expect(inserted).toHaveCount(0)
  await expect(input(page, 96)).toBeFocused()
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await command(page, "get", { id: original.id })).scenes[0].blocks)
    .toEqual(original.scenes[0].blocks)
})
