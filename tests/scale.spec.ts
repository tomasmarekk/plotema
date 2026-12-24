import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"

test("navigate, write and find a specific line among 20,000 dialogue records", async ({ page }) => {
  test.setTimeout(90000)
  const count = 1000
  const scene = (i: number) => ({
    id: "s" + i,
    title: "Take " + i,
    heading: "INTERIOR / STAGE " + i,
    section: "Session " + Math.floor(i / 50),
    synopsis: "",
    notes: "",
    status: "draft",
    blocks: Array.from({ length: 20 }, (_, j) => ({
      id: "l" + i + "_" + j,
      kind: "dialogue",
      speaker: "actor",
      text: "Script line " + j + " in recording session " + i + ".",
    })),
    choices:
      i === count - 1 ? [] : [{ id: "c" + i, label: "", condition: "", effect: "", target: "s" + (i + 1) }],
  })
  const input = {
    id: "test",
    title: "Studio scale",
    revision: 0,
    updatedAt: 0,
    characters: [{ id: "actor", name: "Alex", description: "", color: "#87debc" }],
    scenes: Array.from({ length: count }, (_, i) => scene(i)),
  }
  const buffer = Buffer.from(JSON.stringify(input))
  await page.goto("/")
  await page.getByLabel("Workspace password").fill(process.env.PLOTEMA_TEST_SECRET!)
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.locator(".project-select").click()
  await page.getByRole("menuitem", { name: "Projects" }).click()
  const modal = page.getByRole("dialog")
  await modal.getByRole("button", { name: "Import", exact: true }).click()
  await modal
    .locator("input[type=file]")
    .setInputFiles({ name: "studio.json", mimeType: "application/json", buffer })
  const start = Date.now()
  await modal.getByRole("button", { name: "Import", exact: true }).click()
  await expect(modal).toHaveCount(0, { timeout: 30000 })
  await expect(page.locator(".project-select")).toContainText("Studio scale", { timeout: 30000 })
  const imported = Date.now() - start
  await page.locator(".graph-node.current").waitFor()
  const line = page.locator("#b-l0_0")
  await expect(line).toHaveValue(input.scenes[0].blocks[0].text)
  await line.press("End")
  await expect(line).toBeFocused()
  const times: number[] = []
  for (let i = 0; i < 20; i++) {
    const before = await page.evaluate(() => performance.now())
    await page.keyboard.type("x")
    times.push(
      await page.evaluate(async (before) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return Math.round(performance.now() - before)
      }, before),
    )
  }
  const edited = input.scenes[0].blocks[0].text + "x".repeat(20)
  await expect(line).toHaveValue(edited)
  const write = Date.now()
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved", { timeout: 10000 })
  const ack = Date.now() - write
  const reopen = Date.now()
  await page.reload()
  await expect(line).toHaveValue(edited, { timeout: 30000 })
  await page.locator(".graph-node.current").waitFor()
  const opened = Date.now() - reopen
  const nav = Date.now()
  await page.locator(".nav-tools input").fill("Take 999")
  await page.locator(".scene-link").filter({ hasText: "Take 999" }).click()
  await expect(page.locator(".scene-title")).toHaveText("Take 999")
  const navigate = Date.now() - nav
  const find = Date.now()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue" }).click()
  await page.locator(".pg-query input").fill("l999_19")
  await expect(page.locator(".production-grid [data-line-id]")).toHaveCount(1)
  await expect(page.locator(".production-grid [data-line-id]")).toContainText(
    "Script line 19 in recording session 999.",
  )
  const found = Date.now() - find
  const gridHeapBytes = await page.evaluate(
    () => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize,
  )
  await page.getByRole("button", { name: "Export", exact: true }).click()
  const download = page.waitForEvent("download")
  const exporting = Date.now()
  await modal.getByRole("button", { name: "Export", exact: true }).click()
  const path = await (await download).path()
  const exported = Date.now() - exporting
  const data = await readFile(path)
  const copy = JSON.parse(data.toString("utf8"))
  expect(copy.scenes).toHaveLength(count)
  expect(copy.scenes[0].blocks[0].text).toBe(edited)
  expect(copy.scenes[count - 1].blocks[19]).toMatchObject(input.scenes[count - 1].blocks[19])
  console.log(
    JSON.stringify({
      scenes: count,
      dialogue: count * 20,
      bytes: buffer.length,
      importMs: imported,
      keyToTwoFramesMs: times,
      keyP95Ms: times.slice().sort((a, b) => a - b)[18],
      saveMs: ack,
      reopenMs: opened,
      filterNavigateMs: navigate,
      openGridAndFindMs: found,
      gridHeapBytes,
      exportMs: exported,
      exportBytes: data.length,
    }),
  )
})
