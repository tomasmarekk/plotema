import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { button, test } from "./accountServer"
import { expect } from "@playwright/test"
import type { Project } from "../src/model"

test.use({ managed: true, viewport: { width: 1440, height: 960 }, trace: "off", video: "off", screenshot: "off" })

// Carry one project through the editor, player and production handoff. All
// material is authored through the UI, including both branches and the cast.
test("from a blank script to two playable endings and a translated dialogue handoff", async ({ page, signIn }) => {
  test.setTimeout(90000)
  page.setDefaultTimeout(9000)
  await signIn(page, "editor")
  const form = page.getByRole("dialog").last()
  const script = page.locator(".script-pane")
  const body = page.locator(".manuscript .paragraph textarea")
  const saved = () => expect(page.locator(".save-state")).toHaveText("Saved")
  const tab = (name: string) => page.locator(".workbench-bar").getByRole("tab", { name, exact: true })
  const title = "The Last Ferry"
  const first = "Ferry Landing"
  const action = "An empty boat rocks in the fog."
  const speech = "If we leave now, we’ll catch the tide."
  const translation = "Si partimos ahora, llegaremos a tiempo para la marea."
  const endings = [
    { label: "Cast off", title: "The Far Bank", text: "The rope slips free. A light comes on across the river." },
    { label: "Stay", title: "On the Pier", text: "The last ice floes drift past the empty pier." },
  ]
  const output = process.env.PLOTEMA_JOURNEY_DIR
  async function download(file: string, press: () => Promise<void>) {
    const pending = page.waitForEvent("download")
    await press()
    const result = await pending
    if (output) await result.saveAs(resolve(output, file))
    return readFile(await result.path())
  }

  await button(page, "New project").click()
  await button(form, "Blank project").click()
  await form.getByLabel("Title", { exact: true }).fill(title)
  await form.getByLabel("Scene name").fill(first)
  await form.getByLabel("Scene heading").fill("EXT. FERRY LANDING - DAWN")
  await form.getByLabel("Opening action").fill(action)
  await button(form, "Create").click()
  await expect(body.first()).toHaveValue(action)
  await body.first().press("End")
  await body.first().press("Enter")
  const line = body.nth(1)
  await line.fill(speech)
  await line.press("Tab")
  await line.press("F2")
  await page.getByRole("menuitem", { name: "New character", exact: true }).click()
  await form.getByLabel("Name", { exact: true }).fill("Zoë")
  await button(form, "Save").click()
  await expect(script.locator("button.speaker").first()).toHaveText("Zoë")
  for (const ending of endings) {
    await button(script, "Add choice").click()
    await form.getByLabel("Choice text").fill(ending.label)
    // The first branch of an empty outline already targets a new scene.
    if (ending !== endings[0]) await button(form, "+ New scene").click()
    await form.getByLabel("Title").fill(ending.title)
    await button(form, "Save").click()
    await button(script, "Edit branch in place · " + ending.label).click()
    await script.getByLabel(ending.title + " · Action 1").fill(ending.text)
    await saved()
  }

  await tab("Story map").click()
  await expect(page.locator(".active-view .graph-node")).toHaveCount(3)
  await tab("Script").click()
  await button(page, "Play").click()
  const player = page.locator(".player")
  await expect(player).toContainText(speech)
  for (const ending of endings) {
    await button(player, ending.label).click()
    await expect(player).toContainText(ending.text)
    await expect(player).toContainText("End of story")
    await button(player, "Back").click()
  }
  await page.keyboard.press("Escape")
  await expect(player).toHaveCount(0)

  await tab("Dialogue").click()
  const grid = page.locator(".production-grid")
  const row = grid.locator("[data-line-id]").filter({ hasText: speech })
  await expect(row).toHaveCount(1)
  const id = await row.getAttribute("data-line-id")
  expect(id).toBeTruthy()
  await button(grid, "Translation · Source").click()
  await page.getByRole("menuitem", { name: "Español", exact: true }).click()
  const target = grid.locator(`[data-line-id="${id}"]`)
  await target.press("F2")
  await target.getByRole("textbox").fill(translation)
  await target.getByRole("textbox").press("Control+s")
  await saved()
  const csv = (await download("dialogue-es.csv", () => grid.locator(".pg-csv").click())).toString("utf8")
  expect(csv).toContain(translation)
  expect(csv).toContain("Zoë")
  expect(csv).toContain(id!)

  await page.reload()
  await button(page, title).click()
  await expect(body.first()).toHaveValue(action)
  await expect(line).toHaveValue(speech)
  await button(page, "Export").click()
  const json = await download("story.json", () => button(form, "Export").click())
  const project: Project = JSON.parse(json.toString("utf8"))
  expect(project.title).toBe(title)
  expect(project.scenes).toHaveLength(3)
  expect(project.scenes[0].blocks[1]).toMatchObject({
    id, text: speech, speaker: project.characters.find((person) => person.name === "Zoë")!.id,
    meta: { translations: { es: { text: translation } } },
  })
  for (const ending of endings) {
    const choice = project.scenes[0].choices.find((c) => c.label === ending.label)
    const scene = project.scenes.find((s) => s.id === choice?.target)
    expect(scene?.title).toBe(ending.title)
    expect(scene?.blocks[0].text).toBe(ending.text)
  }

  await tab("Characters").click()
  await button(page.locator(".cast-roster"), "Zoë").click()
  await button(page, "Actor sides").click()
  const sides = page.locator(".sd-desk")
  await sides.getByRole("checkbox", { name: /Whole scene .*Ferry Landing/ }).press("Space")
  await button(sides, "Add whole scenes").click()
  await button(sides, "Preview sides").click()
  await sides.getByRole("textbox", { name: "Public title" }).fill(title)
  await sides.getByRole("textbox", { name: "Public role" }).fill("Ferry captain")
  const proof = sides.locator(".proof-paper")
  await expect(proof).toContainText("FERRY CAPTAIN")
  await expect(proof).not.toContainText(/Zoë|ZOË|Si partimos|The rope slips|The last ice floes/)
  await button(sides, "Plain text").click()
  await expect(form.locator("pre")).toContainText(speech)
  const text = await download("actor-sides.txt", () => button(form, "Save .txt").click())
  expect(text.toString("utf8")).toContain(speech)
  const pdf = await download("actor-sides.pdf", () => button(sides, "Save PDF").click())
  expect(pdf.toString("latin1")).toContain("/Count 1 /Kids")
})
