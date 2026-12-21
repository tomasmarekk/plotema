import { expect, type Page } from "@playwright/test"
import { makeProject } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })
const title = "Check external files"
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

async function seed(page: Page) {
  const { origin } = new URL(page.url())
  async function call(action: string, payload: object) {
    const res = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(res.status()).toBe(200)
    return res.json()
  }
  const file = await call("putAsset", { mime: "image/png", base64: png })
  const project = makeProject("Northern Passage", "Breakwater")
  project.assets = Array.from({ length: 260 }, (_, i) => ({
    ...file,
    id: "photo" + i,
    name: "Dock " + i + ".png",
    description: "",
  }))
  const { id } = await call("save", { project })
  await call("expandScript", { id, revision: 1 })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, title).click()
  return call
}

test("remember, recheck, pause, reconnect and forget a library across editor switches", async ({
  page,
  signIn,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Persistent local folder access is tested with Chromium directory handles",
  )
  // The picker is the only simulated part of folder selection. Use browser
  // files and actual directory handles across IndexedDB transactions and reload.
  await page.addInitScript(() => {
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async ({ mode }: { mode: string }) => {
        if (mode !== "read") throw Error("Read access only")
        const name = document.body.dataset.pick
        if (!name) throw new DOMException("Cancelled", "AbortError")
        const root = await navigator.storage.getDirectory()
        return root.getDirectoryHandle(name)
      },
    })
    Object.defineProperty(FileSystemDirectoryHandle.prototype, "requestPermission", {
      configurable: true,
      value: async ({ mode }: { mode: string }) => {
        if (mode !== "read") throw Error("Read access only")
        document.body.dataset.requested = "yes"
        return document.body.dataset.block ? "denied" : "granted"
      },
    })
  })
  await signIn(page, "editor")
  const outgoing: string[] = []
  page.on("request", (r) => {
    if (/LocalVault|UnsharedFile|AlternateVolume/.test(r.url() + (r.postData() ?? ""))) outgoing.push(r.url())
  })
  const call = await seed(page)
  const dialog = page.getByRole("dialog", { name: title, exact: true })
  const total = dialog.locator(".mc-total")
  const check = button(dialog, "Check saved folder")
  const row = dialog.locator(".mc-item").first()
  await page.evaluate(async (png) => {
    const storage = await navigator.storage.getDirectory()
    const first = await storage.getDirectoryHandle("LocalVault", { create: true })
    const nested = await first.getDirectoryHandle("Nested", { create: true })
    const second = await storage.getDirectoryHandle("AlternateVolume", { create: true })
    const data = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    async function write(dir: FileSystemDirectoryHandle, name: string, bytes: Uint8Array<ArrayBuffer>) {
      const file = await dir.getFileHandle(name, { create: true })
      const writer = await file.createWritable()
      await writer.write(bytes)
      await writer.close()
    }
    await write(first, "Dock 0.png", data)
    for (let i = 0; i < 32; i++) await write(nested, "UnsharedFile" + i + ".png", data)
    await write(second, "Dock 0.png", new Uint8Array(32))
    document.body.dataset.pick = "LocalVault"
  }, png)
  await button(dialog, "Remember folder").click()
  await expect(check).toBeEnabled()
  await expect(dialog.locator(".mc-library")).toContainText("LocalVault")
  await expect(page.locator("body")).not.toHaveAttribute("data-requested", "yes")
  await button(dialog, "Close").click()
  await page.reload()
  await button(page, "Northern Passage").click()
  await button(page, title).click()
  await expect(check).toBeEnabled()
  await expect(page.locator("body")).not.toHaveAttribute("data-requested", "yes")
  await expect(total).toHaveCount(0)
  await page.evaluate(() => (document.body.dataset.block = "yes"))
  await check.press("Enter")
  await expect(dialog.getByRole("alert")).toContainText("Reconnect the drive")
  await expect(total).toHaveCount(0)
  await page.evaluate(() => {
    delete document.body.dataset.block
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = read
      await new Promise<void>((resolve) => {
        window.addEventListener("releaseRead", () => resolve(), { once: true })
        document.body.dataset.reading = "yes"
      })
      return read.call(this)
    }
  })
  await check.click()
  await expect(page.locator("body")).toHaveAttribute("data-reading", "yes")
  await button(dialog, "Pause").click()
  await page.evaluate(() => window.dispatchEvent(new Event("releaseRead")))
  await expect(dialog.getByRole("progressbar")).toContainText("16")
  await expect(total).toHaveCount(0)
  await button(dialog, "Continue").click()
  await expect(total).toContainText("Selected files · 33")
  await expect(total).toContainText("Matched assets · 260 / 260")
  await expect(row).toContainText("Identical content")
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/library.png", animations: "disabled" })
  await button(dialog, "Close").click()
  const compact = "Switch to full editor"
  await button(page.getByRole("dialog", { name: "Read script", exact: true }), compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Assets", exact: true }).click()
  await button(page, title).click()
  await check.click()
  await expect(total).toContainText("Selected files · 33")
  await button(dialog, "Change folder").click()
  await expect(check).toBeEnabled()
  await expect(dialog.locator(".mc-library")).toContainText("LocalVault")
  await expect(total).toContainText("Selected files · 33")
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry("LocalVault", { recursive: true })
  })
  await check.click()
  await expect(dialog.getByRole("alert")).toContainText("Reconnect the drive")
  await expect(total).toHaveCount(0)
  await page.evaluate(() => (document.body.dataset.pick = "AlternateVolume"))
  await button(dialog, "Change folder").click()
  await expect(dialog.locator(".mc-library")).toContainText("AlternateVolume")
  await check.click()
  await expect(row).toContainText("Different content")
  await expect(total).toContainText("Matched assets · 0 / 260")
  await button(dialog, "Forget folder").click()
  await expect(button(dialog, "Remember folder")).toBeEnabled()
  await expect(total).toHaveCount(0)
  await button(dialog, "Close").click()
  await button(page, title).click()
  await expect(button(dialog, "Remember folder")).toBeEnabled()
  expect(
    await page.evaluate(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("AlternateVolume")
      return (await (await folder.getFileHandle("Dock 0.png")).getFile()).size
    }),
  ).toBe(32)
  expect(outgoing).toEqual([])
  const list = await call("list", {})
  expect(list).toHaveLength(1)
  expect(list[0].revision).toBe(3)
})

test("a one-time comparison remains available without directory handles", async ({ page, signIn }) => {
  await page.addInitScript(() => Object.defineProperty(window, "showDirectoryPicker", { value: undefined }))
  await signIn(page, "editor")
  await seed(page)
  const dialog = page.getByRole("dialog", { name: title, exact: true })
  await expect(button(dialog, "Choose files")).toBeEnabled()
  await expect(button(dialog, "Remember folder")).toHaveCount(0)
  await dialog
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "Dock 0.png", buffer: Buffer.from(png, "base64"), mimeType: "image/png" })
  await expect(dialog.locator(".mc-total")).toContainText("Matched assets · 260 / 260")
})

test("a saved folder stays private to its account and project", async ({ page, signIn, browserName }) => {
  test.skip(
    browserName !== "chromium",
    "Persistent local folder access is tested with Chromium directory handles",
  )
  await page.addInitScript(() => {
    Object.defineProperty(window, "showDirectoryPicker", {
      value: async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle("Studio", { create: true }),
    })
  })
  await signIn(page, "editor")
  const call = await seed(page)
  const dialog = page.getByRole("dialog", { name: title, exact: true })
  await button(dialog, "Remember folder").click()
  await expect(button(dialog, "Check saved folder")).toBeEnabled()
  const file = await call("putAsset", { mime: "image/png", base64: png })
  const project = makeProject("Ballad", "Archive")
  project.assets = [{ ...file, id: "photo1", name: "Dock 1.png", description: "" }]
  const { id } = await call("save", { project })
  await call("expandScript", { id, revision: 1 })
  await page.reload()
  await button(page, "Ballad").click()
  await button(page, title).click()
  await expect(button(dialog, "Remember folder")).toBeEnabled()
  for (const actor of ["admin", "editor"] as const) {
    await page.goto("about:blank")
    await page.context().clearCookies()
    await signIn(page, actor)
    await button(page, "Northern Passage").click()
    await button(page, title).click()
    await expect(button(dialog, actor === "editor" ? "Check saved folder" : "Remember folder")).toBeEnabled()
  }
})
