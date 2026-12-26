import { expect, type Page } from "@playwright/test"
import { pathToFileURL } from "node:url"
import { button, test, users } from "./accountServer"
import type { Project, Summary } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1320, height: 810 },
})

const modal = (page: Page) => page.getByRole("dialog").last()
const desk = (page: Page) => page.locator(".tw-desk")

async function read<T>(page: Page, action: string, payload: object = {}): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
async function paste(page: Page, text?: string) {
  await button(page, "Import").click()
  await button(modal(page), "Paste Twee").click()
  if (text === undefined) await button(modal(page), "Try an example").click()
  else await modal(page).getByRole("textbox").fill(text)
  await button(modal(page), "Preview").click()
}
async function finish(page: Page) {
  await button(modal(page), "Create").click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  const projects = await read<Summary[]>(page, "list")
  expect(projects).toHaveLength(1)
  return read<Project>(page, "get", { id: projects[0].id })
}

test("Twee sample preserves branches and device layout, merging names without changing the source", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page)
  const ui = desk(page)
  await expect(ui.locator("h2")).toHaveText("Start")
  await ui.getByText("Show the ticket", { exact: true }).click()
  await expect(ui.locator("h2")).toHaveText("Ticket")
  await button(ui, "Characters").click()
  await button(modal(page), "All").click()
  await modal(page).getByLabel("Characters · Ash").fill("Marin")
  await button(modal(page), "Save").click()
  await expect(ui.locator(".tw-speech b")).toHaveText("Marin")
  await button(ui, "Storylines").click()
  await button(modal(page), "None").click()
  await button(modal(page), "Save").click()
  await button(ui, "Review import").click()
  expect(await read(page, "list")).toEqual([])
  const p = await finish(page)
  expect(p.characters.map((c) => c.name)).toEqual(["Marin"])
  expect(p.scenes[0].blocks[1].speaker).toBe(p.characters[0].id)
  expect(p.scenes[1].blocks[0].speaker).toBe(p.characters[0].id)
  expect(p.storylines ?? []).toHaveLength(0)
  expect(p.scenes[0].notes).toContain("Harbor")
  expect(p.scenes[1].choices.map((c) => c.target)).toEqual([p.scenes[3].id, p.scenes[2].id])
  const points = await page.evaluate(
    (id) => JSON.parse(localStorage.getItem("plotema.graph." + id) ?? "[]"),
    p.id,
  )
  expect(points.map(([id]: [string]) => id).sort()).toEqual(p.scenes.map((s) => s.id).sort())
})

for (const mode of ["Full", "Paged"]) {
  test("warn before exporting a prose-only Twee story without its paragraphs · " + mode, async ({
    page, browser, signIn,
  }, info) => {
    await signIn(page, "editor")
    const opening = "An old lantern lights the pier."
    const ending = "There’s a key under the stairs."
    await paste(page, `:: Start\n${opening}\n[[Walk on->Stairs]]\n\n:: Stairs\n${ending}`)
    await button(desk(page), "Review import").click()
    const project = await finish(page)
    if (mode === "Paged") {
      await read(page, "expandScript", { id: project.id, revision: project.revision, project })
      await page.reload()
      await button(page.getByRole("grid"), project.title).click()
      await button(page.locator(".pg-head"), "Delivery").click()
    } else await page.getByRole("tab", { name: "Delivery", exact: true }).click()
    const build = page.locator(".dl-workspace")
    const warning = build.getByText("This export contains no script paragraphs.", { exact: false })
    await expect(warning).toBeVisible()
    await expect(warning).toContainText("Include action and directions")
    const offline = await browser.newContext({ offline: true, viewport: { width: 390, height: 780 } })
    try {
      const reader = await offline.newPage()
      for (const include of [false, true]) {
        if (include) {
          await build.getByTitle("Include action and directions").click()
          await expect(build.locator(".dl-hash code")).toBeVisible()
          await expect(warning).toHaveCount(0)
        }
        const file = info.outputPath(include ? "prose.html" : "choices.html")
        const download = page.waitForEvent("download")
        await button(build, "Download HTML").click()
        await (await download).saveAs(file)
        await reader.goto(pathToFileURL(file).href)
        await expect(reader.locator("h1")).toHaveText("Start")
        await expect(reader.getByText(opening, { exact: true })).toHaveCount(include ? 1 : 0)
        await reader.getByText("Walk on", { exact: true }).click()
        await expect(reader.locator("h1")).toHaveText("Stairs")
        await expect(reader.getByText(ending, { exact: true })).toHaveCount(include ? 1 : 0)
      }
    } finally {
      await offline.close()
    }
  })
}

test("Twine repairs repeated targets once and recomputes them after editing a scripted passage", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(
    page,
    ':: StoryData\n{"start":"Gone"}\n\n:: Dock\n[[Walk->Old]] [[Run->Old]] [[Road]]\n\n:: Tower\n<<if $ready>>[[Dock]]<</if>>',
  )
  const ui = desk(page)
  await expect(button(ui, "Review import")).toBeDisabled()
  await ui.getByRole("combobox").fill("Dock")
  await page.getByRole("option", { name: "Dock", exact: true }).click()
  await ui.getByText("Walk", { exact: true }).click()
  await expect(modal(page)).toContainText("Choices 2")
  await modal(page).getByRole("combobox").fill("Tower")
  await page.getByRole("option", { name: "Tower", exact: true }).click()
  await button(modal(page), "Save").click()
  await expect(ui.locator(".tw-choice").filter({ hasText: "Tower" })).toHaveCount(2)
  await button(ui, "Create missing scenes").click()
  await ui.getByText("Run", { exact: true }).click()
  await expect(ui.locator("pre")).toContainText("$ready")
  await button(ui, "Edit passage").click()
  await modal(page).getByRole("textbox").fill("A door swings open.\n[[Dock]] [[Lake]]")
  await button(modal(page), "Save").click()
  await expect(button(ui, "Review import")).toBeDisabled()
  await button(ui, "Edit passage").click()
  await modal(page).getByText("Use original text").click()
  await button(modal(page), "Save").click()
  await expect(ui.locator("pre")).toContainText("$ready")
  await button(ui, "Review import").click()
  await expect(button(modal(page), "Create")).toBeDisabled()
  await modal(page)
    .getByText(/Continue with the exclusions/)
    .click()
  const p = await finish(page)
  expect(p.scenes.map((s) => s.title)).toEqual(["Dock", "Tower", "Road"])
  expect(p.scenes[0].choices.map((c) => c.target)).toEqual([p.scenes[1].id, p.scenes[1].id, p.scenes[2].id])
  expect(p.scenes[1].notes).toContain("<<if $ready>>")
  expect(p.scenes[1].choices).toEqual([])
})

test("Twine HTML asks which story to inspect, escapes markup and never saves on discard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = (title: string, body: string) =>
    `<tw-storydata name="${title}" startnode="1"><tw-passagedata pid="1" name="Arrival">${body}</tw-passagedata></tw-storydata>`
  const html = story("First", "One") + story("Second", "&lt;i&gt;Two&lt;/i&gt;")
  await button(page, "Import").click()
  await modal(page)
    .locator("input[type=file]")
    .setInputFiles({ name: "Collection.html", mimeType: "text/html", buffer: Buffer.from(html) })
  await button(modal(page), "Continue").click()
  await expect(modal(page)).toContainText("full source")
  await button(modal(page), "Preview").click()
  await expect(button(modal(page), "Preview")).toBeDisabled()
  await modal(page).getByRole("combobox").fill("Second")
  await page.getByRole("option", { name: /Second/ }).click()
  await button(modal(page), "Preview").click()
  const ui = desk(page)
  await expect(ui.locator("pre")).toHaveText("<i>Two</i>")
  await expect(ui.locator("pre i")).toHaveCount(0)
  await ui.getByLabel("Title", { exact: true }).fill("Different")
  await button(ui, "Back").click()
  await button(modal(page), "Cancel").click()
  await expect(ui.getByLabel("Title", { exact: true })).toHaveValue("Different")
  await button(ui, "Back").click()
  await button(modal(page), "Continue").click()
  await expect(modal(page).getByRole("combobox")).toBeVisible()
  expect(await read(page, "list")).toEqual([])
})

test("Twee search keeps the magnifier and typing area distinct with paged results", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await paste(page, Array.from({ length: 112 }, (_, i) => ":: Room " + i + "\nText " + i).join("\n\n"))
  const ui = desk(page)
  const field = ui.locator(".tw-filter")
  for (const width of [1320, 941, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 768 })
    if (width === 900) await button(ui, "Passages").click()
    await expect(field).toBeVisible()
    await expect
      .poll(() =>
        field.evaluate((el) => {
          const icon = el.querySelector("svg")!.getBoundingClientRect()
          const input = el.querySelector("input")!.getBoundingClientRect()
          const box = el.getBoundingClientRect()
          return (
            icon.left > box.left &&
            icon.width >= 14 &&
            icon.right < input.left &&
            input.width >= 135 &&
            input.right <= box.right &&
            el.closest(".tw-index")!.scrollWidth <= el.closest(".tw-index")!.clientWidth + 1
          )
        }),
      )
      .toBe(true)
    await field.locator("svg").click()
    await expect(field.locator("input")).toBeFocused()
  }
  await field.locator("input").fill("Text 111")
  await button(ui, "Room 111").click()
  await expect(ui.locator("h2")).toHaveText("Room 111")
})

test("Twee search leaves space between five-digit passage numbers and titles", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const text = Array.from({ length: 10_000 }, (_, i) => ":: Passage " + (i + 1) + "\nA line.").join("\n\n")
  await button(page, "Import").click()
  await modal(page)
    .locator("input[type=file]")
    .setInputFiles({ name: "Long.twee", mimeType: "text/plain", buffer: Buffer.from(text) })
  await button(modal(page), "Continue").click()
  await button(modal(page), "Preview").click()
  const ui = desk(page)
  await expect(ui.locator(".tw-item")).toHaveCount(24)
  await ui.locator(".tw-filter input").fill("Passage 10000")
  const row = button(ui, "Passage 10000")
  await expect(row).toBeVisible()
  for (const width of [1280, 941, 320]) {
    await page.setViewportSize({ width, height: 768 })
    if (width === 320) await button(ui, "Passages").click()
    await expect(row).toBeVisible()
    const gap = await row.evaluate((el) => {
      const r = document.createRange()
      r.selectNodeContents(el.querySelector("small")!)
      return el.querySelector(".ellipsis")!.getBoundingClientRect().left - r.getBoundingClientRect().right
    })
    expect(gap).toBeGreaterThanOrEqual(6)
  }
})
