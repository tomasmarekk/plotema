import { expect, type Page } from "@playwright/test"
import { makeProject, makeScene, type Asset, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function image(page: Page, id: string, width: number): Promise<Asset> {
  const base64 = await page.evaluate((width) => {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = 32
    canvas.getContext("2d")!.fillRect(0, 0, width, 16)
    return canvas.toDataURL("image/png").split(",")[1]
  }, width)
  const media = await request<Pick<Asset, "hash" | "bytes" | "mime">>(page, "putAsset", {
    mime: "image/png",
    base64,
  })
  return { ...media, id, name: id + ".png", description: "" }
}

async function library(page: Page) {
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Assets").click()
  await expect(page.locator(".media-index")).toBeVisible()
}

test("the library opens the exact panel and detaches only the deleted image across scene-local IDs", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Light study", "Harbour")
  project.scenes.push(makeScene("Sea wall"))
  project.assets = [await image(page, "cloud", 48), await image(page, "tower", 64)]
  for (const scene of project.scenes) {
    const lineId = scene.blocks[0].id
    scene.blocks[0].text = "The lighthouse falls dark."
    scene.shots = [
      {
        id: "wide",
        title: "Evening",
        framing: "Wide",
        movement: "",
        lens: "",
        setup: "Boat",
        minutes: 10,
        castIds: [],
        notes: "Preserve reflections.",
        panels: [
          { id: "opening", action: "A beam.", durationMs: 1100, imageId: "tower", lineId },
          { id: "closing", action: scene.title + " fades.", durationMs: 930, imageId: "cloud", lineId },
        ],
      },
    ]
  }
  const saved = await request(page, "save", { project })
  const get = () => request(page, "get", { id: saved.id })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Harbour")
  await library(page)
  const info = page.locator(".media-info")
  await expect(info.getByRole("button", { name: /^Storyboard/ })).toHaveCount(2)
  await info.getByRole("button", { name: /Storyboard.*01\.02.*Sea wall/ }).click()
  await expect(page.locator(".sb-screen img")).toHaveJSProperty("naturalWidth", 48)
  await expect(page.locator(".sb-entry[aria-pressed=true]")).toContainText("Sea wall fades.")
  await library(page)
  await button(info, "More actions").click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await button(page.getByRole("dialog"), "Delete").click()
  await expect(page.locator(".media-preview img")).toHaveJSProperty("naturalWidth", 64)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).assets?.length).toBe(1)
  const expected = structuredClone(saved.scenes)
  for (const scene of expected) delete scene.shots![0].panels[1].imageId
  expect((await get()).scenes).toEqual(expected)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get()).scenes).toEqual(saved.scenes)
  expect((await get()).assets).toEqual(saved.assets)
})

test("a late failure from a previous image never hides the active preview", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = makeProject("Reference frames", "Early light")
  const cloud = await image(page, "cloud", 48)
  const tower = await image(page, "tower", 64)
  p.assets = [cloud, tower]
  await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Early light")
  await library(page)
  const preview = page.locator(".media-preview img")
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
  let release!: () => void
  const wait = new Promise<void>((ready) => {
    release = ready
  })
  await page.route("**/api/call", async (route) => {
    const data = route.request().postDataJSON()
    if (data.action !== "getAsset" || data.payload.hash !== tower.hash) return route.continue()
    await wait
    await route.fulfill({ status: 404, json: { code: "not_found" } })
  })
  const requested = page.waitForRequest(
    (req) => req.url().endsWith("/api/call") && req.postDataJSON().payload?.hash === tower.hash,
  )
  const list = page.locator(".media-index")
  await list.getByRole("button", { name: /tower\.png/ }).click()
  await requested
  await expect(preview).toHaveCount(0)
  await list.getByRole("button", { name: /cloud\.png/ }).click()
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
  const failure = page.waitForResponse(
    (response) => response.url().endsWith("/api/call") && response.status() === 404,
  )
  release()
  await (await failure).finished()
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await expect(preview).toHaveJSProperty("naturalWidth", 48)
})
