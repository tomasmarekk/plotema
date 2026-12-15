import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

async function openBoard(page: Page, title: string) {
  await button(page, title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await page.keyboard.press("Control+g")
  const field = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await field.fill("Storyboard")
  await field.press("Enter")
  await expect(button(page.locator(".sb"), "New shot")).toBeVisible()
}

async function setup(page: Page) {
  const { origin } = new URL(page.url())
  async function request(action: "save" | "get", payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const project = example()
  const first = project.scenes[0]
  delete first.shots
  first.blocks[2].timing = { durationMs: 3456 }
  const original = await request("save", { project })
  await button(page, "Refresh projects").click()
  await openBoard(page, original.title)
  const read = () => request("get", { id: original.id })
  const shots = async () => (await read()).scenes[0].shots ?? []
  return { original, read, shots }
}

async function choose(page: Page, dialog: Locator, name: string, query: string) {
  await dialog.getByRole("combobox", { name, exact: true }).fill(query)
  await page.getByRole("option").filter({ hasText: query }).click()
}

test("frame the listener, add a second panel, edit it and undo without retiming the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read, shots } = await setup(page)
  await button(page, "New shot").click()
  const add = page.getByRole("dialog", { name: "New shot" })
  await add.getByLabel("Title", { exact: true }).fill("She recognizes him")
  await add.getByLabel("Framing").fill("Close-up")
  await add.getByLabel("Camera movement").fill("Push in")
  await add.getByLabel("Lens").fill("50 mm")
  await add.getByLabel("Setup", { exact: true }).fill("Radio desk")
  await add.getByLabel("Setup time (min)").fill("12")
  await choose(page, add, "In frame", "Mara Vale")
  await add.getByLabel("Shot notes").fill("Hold after his question.")
  await add.getByLabel("Panel action").fill("Her hand freezes.")
  await choose(page, add, "Script line", "this is the Meridian")
  await add.getByLabel("Duration (ms)").fill("0")
  await expect(button(add, "Save")).toBeDisabled()
  await button(add, "Match cue duration").click()
  await expect(add.getByLabel("Duration (ms)")).toHaveValue("3456")
  await add.getByLabel("Panel action").press("Control+Enter")
  const inspector = page.locator(".sb-inspector")
  await expect(inspector).toContainText("Her hand freezes.")
  await expect(inspector).toContainText("Mara Vale")
  await expect(inspector).toContainText("Eli Ward")
  await button(inspector, "Add panel").click()
  const append = page.getByRole("dialog", { name: "Add panel" })
  await expect(append.getByLabel("Lens")).toHaveValue("50 mm")
  await append.getByLabel("Panel action").fill("Her fingers loosen.")
  await append.getByLabel("Duration (ms)").fill("970")
  await button(append, "Save").click()
  await expect(inspector).toContainText("Her fingers loosen.")
  await expect.poll(async () => (await shots())[0]?.panels.length).toBe(2)
  const before = await shots()
  expect(before).toMatchObject([
    {
      title: "She recognizes him",
      framing: "Close-up",
      movement: "Push in",
      lens: "50 mm",
      setup: "Radio desk",
      minutes: 12,
      castIds: ["mara"],
      notes: "Hold after his question.",
      panels: [
        { lineId: original.scenes[0].blocks[2].id, durationMs: 3456, action: "Her hand freezes." },
        { durationMs: 970, action: "Her fingers loosen." },
      ],
    },
  ])
  const [first, second] = before[0].panels
  expect(first.id).not.toBe(second.id)
  await button(inspector, "Edit shot and panel").click()
  const edit = page.getByRole("dialog", { name: "Edit shot and panel" })
  await edit.getByLabel("Lens").fill("65 mm")
  await edit.getByLabel("Panel action").fill("She turns away.")
  await button(edit, "Save").click()
  await expect
    .poll(shots)
    .toEqual([{ ...before[0], lens: "65 mm", panels: [first, { ...second, action: "She turns away." }] }])
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(shots).toEqual(before)
  expect((await read()).scenes[0].blocks).toEqual(original.scenes[0].blocks)
})

test("an uploaded panel image can be reused after reload and travels once in the portable file", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read, shots } = await setup(page)
  const png = await readFile("src-tauri/icons/128x128.png")
  const name = "Signal.png"
  const uploads: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.postDataJSON()?.action === "putAsset") uploads.push("putAsset")
  })
  const add = page.getByRole("dialog", { name: "New shot" })
  async function stage() {
    await button(page, "New shot").click()
    const chooseFile = page.waitForEvent("filechooser")
    await button(add, "Upload image").click()
    await (await chooseFile).setFiles({ name, mimeType: "image/png", buffer: png })
    await expect(add.getByRole("img", { name })).toHaveJSProperty("naturalWidth", 128)
  }
  await stage()
  await button(add, "Cancel").click()
  await expect(add).toHaveCount(0)
  expect(uploads).toHaveLength(0)
  expect(await read()).toEqual(original)
  await stage()
  await button(add, "Save").click()
  const image = page.locator(".sb-screen").getByRole("img", { name })
  await expect(image).toHaveJSProperty("naturalWidth", 128)
  await expect.poll(shots).toHaveLength(1)
  const asset = (await read()).assets!.find((a) => a.name === name)!
  expect(asset.hash).toBe(createHash("sha256").update(png).digest("hex"))
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await page.reload()
  await openBoard(page, original.title)
  await expect(image).toHaveJSProperty("naturalWidth", 128)
  await button(page.locator(".sb-inspector"), "Add panel").click()
  const append = page.getByRole("dialog", { name: "Add panel" })
  await choose(page, append, "Panel image", name)
  await expect(append.getByRole("img", { name })).toHaveJSProperty("naturalWidth", 128)
  await button(append, "Save").click()
  await expect.poll(async () => (await shots())[0].panels.map((p) => p.imageId)).toEqual([asset.id, asset.id])
  expect(uploads).toHaveLength(1)
  await button(page, "Export").click()
  const download = page.waitForEvent("download")
  await button(page.getByRole("dialog", { name: "Export" }), "Export").click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.plotema$/)
  const bundle = JSON.parse(await readFile(await file.path(), "utf8"))
  expect(bundle.format).toBe("plotema-1")
  expect(bundle.project.scenes[0].shots).toEqual(await shots())
  expect(bundle.media[asset.hash]).toEqual({ mime: "image/png", base64: png.toString("base64") })
})
