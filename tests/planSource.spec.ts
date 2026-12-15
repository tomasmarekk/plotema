import { expect, type Locator, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { crc32 } from "node:zlib"
import { makeProject, type Asset, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

async function request<T>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

const privateTag = "Lighting team location scout"
type Source = "png" | "jpeg" | "webp" | "broken"

async function chart(page: Page, format: Source) {
  const mime = "image/" + (format === "broken" ? "png" : format)
  const data = await page.evaluate((type) => {
    // A 64 x 32 lossless WebP, teal on the left and transparent on the right.
    // WebKit supports decoding WebP but its canvas encoder may fall back to PNG.
    if (type === "image/webp") return "UklGRigAAABXRUJQVlA4TBwAAAAvP8AHEA8wy3M3qvMf8BALJvOXDqE3ov9RBdsA"
    const canvas = document.createElement("canvas")
    canvas.width = type === "image/png" ? 3072 : 120
    canvas.height = canvas.width / 4
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "#0077cc"
    ctx.fillRect(canvas.width / 2, 0, canvas.width / 2, canvas.height)
    return canvas.toDataURL(type).split(",")[1]
  }, mime)
  let bytes = Buffer.from(data, "base64")
  if (format === "png") {
    // A valid tEXt chunk after IHDR. The map can be used, its provenance must stay private.
    const text = Buffer.from("tEXtAuthor\0" + privateTag)
    const chunk = Buffer.alloc(text.length + 8)
    chunk.writeUInt32BE(text.length - 4, 0)
    text.copy(chunk, 4)
    chunk.writeUInt32BE(crc32(text), text.length + 4)
    bytes = Buffer.concat([bytes.subarray(0, 33), chunk, bytes.subarray(33)])
  } else if (format === "broken") {
    // An intact header passes the media signature check, but no image data follows.
    bytes = bytes.subarray(0, 33)
  }
  const media = await request<Pick<Asset, "hash" | "bytes" | "mime">>(page, "putAsset", {
    mime,
    base64: bytes.toString("base64"),
  })
  return { ...media, id: "chart", name: "Scout copy", description: "" }
}

const background = (dialog: Locator) =>
  dialog.getByRole("checkbox", { name: "Background images", exact: true })

async function open(page: Page, format: Source | "sample") {
  const project = makeProject("Night ferry", "Late arrival")
  const locationId = format === "sample" ? "north-point" : "terminal"
  const asset = format === "sample" ? undefined : await chart(page, format)
  if (asset) project.assets = [asset]
  project.locations = [{ id: locationId, name: "Dock", description: "", mapId: asset?.id }]
  project.scenes[0].locationId = locationId
  project.scenes[0].pin = { x: 0.3, y: 0.5 }
  if (format === "png") {
    project.floors = [{ id: "loft", locationId, name: "Watch room", assetId: asset!.id }]
    project.mapMarks = [
      {
        id: "exit",
        locationId,
        floorId: "loft",
        kind: "spot",
        label: "Exit",
        color: "#ade099",
        points: [{ x: 0.6, y: 0.24 }],
        notes: "",
      },
    ]
  }
  const stored = await request<Project>(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, stored.title).click()
  await page.getByRole("tab", { name: "Locations", exact: true }).click()
  await button(page, "Location plans").click()
  const dialog = page.getByRole("dialog", { name: "Location plans", exact: true })
  await expect(background(dialog)).not.toBeChecked()
  await expect(button(dialog, "Save SVG")).toBeEnabled()
  return dialog
}

async function toggle(dialog: Locator, control: Locator) {
  const preview = dialog.locator(".lp-sheet img")
  const before = await preview.getAttribute("src")
  await control.press("Space")
  await expect(preview).not.toHaveAttribute("src", before!)
  await expect(preview).toHaveAttribute("src", /^blob:/)
  await expect(button(dialog, "Save SVG")).toBeEnabled()
}

async function exportSvg(page: Page, dialog: Locator) {
  const download = page.waitForEvent("download")
  await button(dialog, "Save SVG").click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.svg$/)
  return readFile(await file.path(), "utf8")
}

async function raster(page: Page, svg: string) {
  const url = /<image\s[^>]*href="([^"]+)"/.exec(svg)?.[1]
  expect(url).toMatch(/^data:image\/(png|jpeg);base64,/)
  expect(Buffer.from(url!.split(",")[1], "base64").includes(privateTag)).toBe(false)
  return page.evaluate(async (data) => {
    const image = new Image()
    image.src = data
    await image.decode()
    const canvas = document.createElement("canvas")
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(image, 0, 0)
    const pixel = (x: number) => Array.from(ctx.getImageData(x, 1, 1, 1).data)
    return { width: canvas.width, height: canvas.height, left: pixel(1), right: pixel(canvas.width - 2) }
  }, url!)
}

test("a shared plan decodes once, drops image metadata and exports opaque artwork at print scale", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await open(page, "png")
  await toggle(dialog, dialog.getByRole("checkbox", { name: "All floors", exact: true }))
  let loads = 0,
    checks = 0
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call") || req.method() !== "POST") return
    const { action, payload } = req.postDataJSON()
    if (action === "getAsset") loads++
    if (action === "atlasHandoff" && payload.artwork && payload.floorIds.length === 2) checks++
  })
  await toggle(dialog, background(dialog))
  expect(loads).toBe(1)
  const svg = await exportSvg(page, dialog)
  expect(loads).toBe(1)
  expect(checks).toBe(2)
  expect(await raster(page, svg)).toEqual({
    width: 2048,
    height: 512,
    left: [255, 255, 255, 255],
    right: [0, 119, 204, 255],
  })
})

test("a small JPEG keeps its original resolution", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const dialog = await open(page, "jpeg")
  await toggle(dialog, background(dialog))
  expect(await raster(page, await exportSvg(page, dialog))).toMatchObject({ width: 120, height: 30 })
})

test("transparent WebP plans become self-contained still images on white", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const dialog = await open(page, "webp")
  await toggle(dialog, background(dialog))
  expect(await raster(page, await exportSvg(page, dialog))).toMatchObject({
    width: 64,
    height: 32,
    right: [255, 255, 255, 255],
  })
})

test("the built-in chart exports as a raster without an external reference", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const dialog = await open(page, "sample")
  await toggle(dialog, background(dialog))
  const svg = await exportSvg(page, dialog)
  expect(svg).not.toContain("north-point.svg")
  expect(await raster(page, svg)).toMatchObject({ width: 1920, height: 1080 })
})

test("a corrupt artwork blocks export until the author explicitly disables background images", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await open(page, "broken")
  await background(dialog).press("Space")
  await expect(dialog.getByRole("alert")).toContainText("Cannot prepare this image.")
  await expect(button(dialog, "Save SVG")).toBeDisabled()
  await expect(button(dialog, "Save HTML")).toBeDisabled()
  await background(dialog).press("Space")
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(button(dialog, "Save SVG")).toBeEnabled()
  const svg = await exportSvg(page, dialog)
  expect(svg).not.toMatch(/<image\b|data:image\//)
  expect(svg).toContain("Late arrival")
})
