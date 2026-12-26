import { expect, type Locator, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project, type Summary } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

async function request<T>(page: Page, action: string, payload: object = {}) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json() as Promise<T>
}

function file(project: Project) {
  const header = { format: "plotema-script/1", sceneCount: project.scenes.length, project: { ...project, scenes: [] } }
  const lines = [header, ...project.scenes].map((row) => JSON.stringify(row))
  return { name: "Harbor Café.jsonl", mimeType: "application/octet-stream", buffer: Buffer.from(lines.join("\r\n")) }
}

async function open(page: Page, cs = false) {
  const name = cs ? "Importovat stránkovaný scénář" : "Import paged script"
  await button(page, name + " · .jsonl").click()
  return page.getByRole("dialog", { name, exact: true })
}

test("preview a large hosted copy, cancel between chunks and recover a lost confirmation without a second write", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const source = makeProject("Night Service", "Platform")
  const original = await request<Project>(page, "save", { project: source })
  source.title = "Night Service · Translation"
  const first = source.scenes[0]
  first.blocks = [makeBlock("action", "The lights come on along the harbor’s edge.")]
  first.blocks[0].meta = { translations: { ja: { text: "港が明るくなる。", status: "final" } } }
  const last = makeScene("Lighthouse")
  first.choices = [makeChoice(last.id, "Continue")]
  source.scenes.push(last)
  source.outline = source.scenes.map(({ id }) => ({ type: "scene", id }))
  growCastProject(source)
  const upload = file(source)
  const endpoint = "**/api/script-import"
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let pause = true
  let confirmations = 0
  let lost = false
  let hideList = false
  const offsets: number[] = []
  await page.route(endpoint, async (route) => {
    const headers = route.request().headers()
    const action = headers["plotema-action"]
    if (action === "chunk") {
      const offset = Number(headers["plotema-offset"])
      if (pause && offset) {
        held.resolve()
        await release.promise
        return route.abort()
      }
      if (!pause) offsets.push(offset)
    }
    if (action === "apply") {
      confirmations++
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      lost = true
      hideList = true
      return route.abort()
    }
    await route.continue()
  })
  await page.route("**/api/call", async (route) => {
    if (hideList && route.request().postDataJSON().action === "list") {
      hideList = false
      return route.abort()
    }
    await route.continue()
  })
  await button(page, "Import").click()
  let dialog = await open(page)
  await dialog.getByLabel("Choose file").setInputFiles(upload)
  await button(dialog, "Preview").click()
  await held.promise
  try {
    await expect(dialog.getByRole("progressbar")).toBeVisible()
    const cancelled = page.waitForResponse((r) => r.request().headers()["plotema-action"] === "cancel")
    await button(dialog, "Cancel").click()
    expect((await cancelled).status()).toBe(200)
    expect(await request(page, "list")).toHaveLength(1)
  } finally {
    pause = false
    release.resolve()
  }
  dialog = await open(page)
  await dialog.getByLabel("Choose file").setInputFiles(upload)
  await button(dialog, "Preview").click()
  const create = button(dialog, "Create copy")
  await expect(create).toBeFocused({ timeout: 20000 })
  await expect(dialog).toContainText(source.title)
  await expect(dialog).toContainText("Scenes 519")
  await expect(dialog).toContainText("Choices 1")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await dialog.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/import-wide.png", animations: "disabled" })
  expect(offsets).toEqual([0, 4194304, 8388608])
  expect(await request(page, "list")).toHaveLength(1)
  await page.keyboard.press("Enter")
  await expect(dialog.getByRole("alert")).toContainText("may already exist", { timeout: 20000 })
  expect(lost).toBe(true)
  await button(dialog, "Check again").click()
  await expect(page.locator(".script-browser")).toContainText(first.blocks[0].text)
  expect(confirmations).toBe(1)
  const rows = await request<Summary[]>(page, "list")
  expect(rows).toHaveLength(2)
  const copy = rows.find((row) => row.id !== original.id)!
  expect(copy).toMatchObject({ title: source.title, paged: true, revision: 1 })
  expect(await request(page, "get", { id: original.id })).toEqual(original)
  await page.reload()
  await button(page, source.title).click()
  await expect(page.locator(".script-browser")).toContainText(first.blocks[0].text)
  const result = await request<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: copy.id, revision: 1, position: 0, sceneId: first.id,
  })
  expect(result.scene).toMatchObject({ ...first })
})

test("a narrow Czech upload rejects the last record and Escape discards a valid preview", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.setViewportSize({ width: 320, height: 720 })
  await page.reload()
  await button(page, "Import").click()
  const dialog = await open(page, true)
  const source = makeProject("Příběh na konci nástupiště ".repeat(4).trim(), "Příjezd")
  const good = file(source)
  const choose = dialog.getByLabel("Vybrat soubor")
  await choose.setInputFiles({ ...good, buffer: good.buffer.subarray(0, -1) })
  await button(dialog, "Náhled").click()
  await expect(dialog.getByRole("alert")).toContainText("JSONL")
  await choose.setInputFiles(good)
  await button(dialog, "Náhled").click()
  await expect(button(dialog, "Vytvořit kopii")).toBeFocused()
  await expect(dialog).toContainText(source.title)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await dialog.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/import-narrow.png", animations: "disabled" })
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const cancelled = page.waitForResponse((r) => r.request().headers()["plotema-action"] === "cancel")
  await page.keyboard.press("Escape")
  expect((await cancelled).status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  await expect(button(page, "Importovat stránkovaný scénář · .jsonl")).toBeFocused()
  expect(await request(page, "list")).toEqual([])
})

test("distinguish admission rejection from an uncertain write and release both previews on exit", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const source = file(makeProject("Harbour", "Signal"))
  let attempts = 0
  await page.route("**/api/script-import", async (route) => {
    if (route.request().headers()["plotema-action"] !== "apply") return route.continue()
    attempts++
    if (attempts === 3) return route.continue()
    await route.fulfill({
      status: 503,
      headers: attempts === 1 ? { "Plotema-Admission": "rejected", "Retry-After": "1" } : {},
      json: { code: "storage" },
    })
  })
  const submit = async (dialog: Locator) => {
    await dialog.getByLabel("Choose file").setInputFiles(source)
    await button(dialog, "Preview").click()
    await button(dialog, "Create copy").click()
  }
  const cancellation = () => page.waitForResponse((r) => r.request().headers()["plotema-action"] === "cancel")
  const dialog = await open(page)
  const rejected = cancellation()
  await submit(dialog)
  await expect(dialog.getByRole("alert")).toContainText("busy")
  expect((await rejected).status()).toBe(200)
  await submit(dialog)
  await expect(dialog.getByRole("alert")).toContainText("may already exist")
  await button(dialog, "Check again").click()
  await expect(dialog.getByRole("alert")).toContainText("may already exist")
  expect(attempts).toBe(2)
  const uncertain = cancellation()
  await page.keyboard.press("Escape")
  expect((await uncertain).status()).toBe(200)
  expect(await request(page, "list")).toEqual([])
  await submit(await open(page))
  await expect(page.locator(".script-browser")).toContainText("Harbour")
  expect(attempts).toBe(3)
  expect(await request(page, "list")).toHaveLength(1)
})

test.describe("workspace-wide accounts", () => {
  test.use({ managed: false })

  test("reloading releases the unfinished preview and the next import opens its own script", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const source = makeProject("Night train", "Terminus")
    source.scenes[0].blocks[0].text = "The engine slows to a halt."
    const preview = async () => {
      await page.getByRole("button", { name: /^Projects · / }).click()
      await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
      await button(page.getByRole("dialog"), "Import").click()
      const dialog = await open(page)
      await dialog.getByLabel("Choose file").setInputFiles(file(source))
      await button(dialog, "Preview").click()
      const create = button(dialog, "Create copy")
      await expect(create).toBeFocused()
      return create
    }
    const first = page.waitForRequest((r) => r.headers()["plotema-action"] === "preview")
    await preview()
    const token = (await first).headers()["plotema-import"]
    await page.reload()
    await expect(page.getByRole("button", { name: /^Projects · / })).toBeVisible()
    // The disappearing document may not report its keepalive request.
    // Verify the actual server state by attempting the old confirmation.
    const { origin } = new URL(page.url())
    const stale = await page.request.post(origin + "/api/script-import", {
      headers: {
        Origin: origin,
        "Content-Type": "application/octet-stream",
        "Plotema-Import": token,
        "Plotema-Action": "apply",
        "Plotema-User": users.editor.username,
      },
    })
    expect(stale.status()).toBe(409)
    const create = await preview()
    await create.click()
    await expect(page.locator(".script-browser")).toContainText(source.scenes[0].blocks[0].text)
    const rows = await request<Summary[]>(page, "list")
    expect(rows.filter((r) => r.title === source.title)).toHaveLength(1)
  })
})
