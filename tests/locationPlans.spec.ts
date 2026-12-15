import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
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
const desk = (page: Page) => page.getByRole("dialog", { name: "Location plans" })
const act = (page: Page, label: string) => button(desk(page), label).click()
const ready = (page: Page) => expect(button(desk(page), "Save HTML")).toBeEnabled()
const select = (page: Page, label: string) =>
  desk(page).getByRole("checkbox", { name: label, exact: true }).press("Space")
const shown = (page: Page) => desk(page).locator(".lp-sheet img")
declare global {
  interface Window {
    planImages: Map<string, Blob>
  }
}
async function sheet(page: Page) {
  await ready(page)
  return shown(page).evaluate(async (el) => {
    const image = el as HTMLImageElement
    await image.decode()
    return window.planImages.get(image.src)!.text()
  })
}
async function request(page: Page, action: string, payload: object): Promise<Project> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
async function open(page: Page, large = false) {
  const project = example()
  project.id = "freight-hall"
  project.title = "Night train"
  project.floors = [{ locationId: "north-point", id: "upper", name: "Gantry" }]
  project.scenes[0].title = "Lower entrance"
  project.scenes[1].title = "Crossing above"
  project.scenes[1].floorId = "upper"
  project.mapMarks = [
    {
      id: "case",
      kind: "spot",
      locationId: "north-point",
      color: "#699aa8",
      points: [{ x: 0.11, y: 0.35 }],
      label: "Blue case",
      notes: "Check the inside pocket",
      link: { kind: "character", target: "mara" },
    },
    {
      id: "door",
      kind: "zone",
      locationId: "north-point",
      floorId: "upper",
      color: "#223344",
      points: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0 },
        { x: 0, y: 0.5 },
      ],
      label: "Cargo door",
      notes: "Keep shut",
    },
    {
      id: "path",
      kind: "path",
      locationId: "north-point",
      floorId: "upper",
      color: "#889966",
      points: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.6 },
      ],
      label: "Dolly movement",
      notes: "Hidden dolly note",
    },
  ]
  if (large) {
    const m = project.mapMarks[0]
    project.mapMarks.push(
      ...Array.from({ length: 251 }, (_, i) => ({ ...m, id: "box" + i, label: "Case " + i })),
    )
  }
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Locations", exact: true }).click()
  // Keep the actual SVG blobs for comparison. The app allows blob images
  // but deliberately does not enable them as fetch destinations.
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL)
    window.planImages = new Map()
    URL.createObjectURL = (blob) => {
      const url = create(blob)
      if (blob instanceof Blob && blob.type.startsWith("image/svg+xml")) window.planImages.set(url, blob)
      return url
    }
  })
  await button(page, "Location plans").click()
  await expect(desk(page)).toBeVisible()
  return saved
}
async function download(page: Page, label: string) {
  const event = page.waitForEvent("download")
  await act(page, label)
  const file = await event
  const content = await readFile(await file.path(), "utf8")
  return { name: file.suggestedFilename(), content }
}
test("plans include only selected records and save the exact current sheet or full packet", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await open(page)
  const first = await sheet(page)
  expect(first).toContain("Blue case")
  expect(first).toContain("Lower entrance")
  for (const s of [
    "Crossing above",
    "Gantry",
    "Mara Vale",
    "Cargo door",
    "Check the inside",
    "<image",
    "freight-hall",
    "Night train",
  ])
    expect(first).not.toContain(s)
  await select(page, "All floors")
  await select(page, "Annotation notes")
  await select(page, "Linked names")
  await select(page, "Story connections")
  await ready(page)
  await act(page, "Select items")
  const query = desk(page).getByRole("textbox", { name: "Filter" })
  await query.fill("dolly")
  await select(page, "Select all matches")
  await expect(desk(page).getByRole("checkbox", { name: "Dolly movement" })).not.toBeChecked()
  await ready(page)
  await act(page, "Plan contents")
  const main = await sheet(page)
  expect(main).toContain("Mara Vale")
  expect(main).toContain("Check the inside pocket")
  expect(main).toContain("→")
  await act(page, "Next sheet")
  const other = await sheet(page)
  expect(other).toContain("Crossing above")
  expect(other).toContain("Cargo door")
  expect(other).not.toContain("Dolly")
  expect(other).not.toContain("Blue case")
  const single = await download(page, "Save SVG")
  expect(single.name).toMatch(/ - 2\.svg$/)
  expect(single.content).toBe(other)
  const packet = await download(page, "Save HTML")
  expect(packet.name).toMatch(/\.html$/)
  expect(packet.content).toContain(main)
  expect(packet.content).toContain(other)
  expect(packet.content).not.toMatch(/<script|Dolly|Hidden dolly|freight-hall|Night train/)
  const doc = await page.context().newPage()
  await doc.setContent(packet.content)
  await expect(doc.locator("article>svg")).toHaveCount(2)
  expect(await doc.locator("svg text").allTextContents()).toContain("Keep shut")
  await doc.close()
  expect(await request(page, "get", { id: original.id })).toEqual(original)
})

test("a conflicting save blocks a download until the latest head is reviewed", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await open(page)
  await select(page, "Annotation notes")
  expect(await sheet(page)).toContain("Check the inside pocket")
  p.mapMarks![0].label = "Replacement case"
  await request(page, "save", { project: p })
  const downloads: string[] = []
  page.on("download", (d) => downloads.push(d.suggestedFilename()))
  await act(page, "Save HTML")
  await expect(desk(page).getByRole("alert")).toContainText("The project changed.")
  await expect(button(desk(page), "Save SVG")).toBeDisabled()
  await act(page, "Refresh script")
  const preview = await sheet(page)
  expect(preview).toContain("Replacement case")
  expect(preview).not.toContain("Check the inside pocket")
  expect(downloads).toEqual([])
  expect((await download(page, "Save SVG")).content).toBe(preview)
})

test("an oversized floor can be reduced from the filtered list with no silent truncation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page, true)
  await expect(desk(page).getByRole("alert")).toContainText("250 items")
  await expect(button(desk(page), "Save SVG")).toBeDisabled()
  await act(page, "Select items")
  const query = desk(page).getByRole("textbox", { name: "Filter" })
  await query.fill("Case ")
  await select(page, "Select all matches")
  await query.fill("Case 250")
  await select(page, "Case 250")
  const key = await sheet(page)
  expect(key).toContain("Case 250")
  expect(key).not.toContain("Case 249")
  await act(page, "Plan contents")
  await select(page, "Main floor")
  await expect(button(desk(page), "Save HTML")).toBeDisabled()
  await expect(desk(page)).toContainText("Select a floor")
})

test("Letter sheets, navigation, print isolation and narrow layout keep full-page legends together", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  await ready(page)
  await act(page, "US Letter")
  await select(page, "Full-page maps")
  await select(page, "All floors")
  const main = await sheet(page)
  expect(main).toContain('height="958"')
  expect(main).not.toContain("Blue case")
  await page.keyboard.press("PageDown")
  expect(await sheet(page)).toContain("Blue case")
  await page.keyboard.press("PageUp")
  expect(await sheet(page)).toBe(main)
  await page.evaluate(() => {
    window.print = () => {
      const proof = document.querySelector(".lp-print.lp-letter")
      document.body.dataset.sheets = String(proof?.querySelectorAll("img").length)
      document.body.dataset.ready = String(
        [...proof!.querySelectorAll("img")].every(
          (i) => i.complete && i.naturalWidth === 1240 && i.naturalHeight === 958,
        ),
      )
    }
  })
  await act(page, "Print / PDF")
  await expect(page.locator("body")).toHaveAttribute("data-sheets", "4")
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true")
  await expect(page.locator(".lp-print")).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 720 })
  await act(page, "Settings")
  await expect(shown(page)).toBeInViewport({ ratio: 0.98 })
  await act(page, "Zoom in")
  await act(page, "Fit page")
  await act(page, "Next sheet")
  await expect(shown(page)).toBeInViewport({ ratio: 0.98 })
  expect(await desk(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0)
  await page.keyboard.press("Escape")
  await expect(desk(page)).toHaveCount(0)
})
