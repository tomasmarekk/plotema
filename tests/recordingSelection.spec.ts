import { expect, type Page } from "@playwright/test"
import { makeProject, type Block, type Status } from "../src/model"
import { button, test } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const tab = (page: Page, name: string) =>
  page.locator(".workbench-bar").getByRole("tab", { name, exact: true })

function line(id: string, speaker: string, text?: string, status: Status = "final", tag = "es"): Block {
  return {
    id,
    speaker,
    text: "Source " + id,
    kind: "dialogue",
    meta: {
      direction: "Private direction",
      listener: "Cora",
      tags: "Private tag",
      translations: text ? { [tag]: { text, status } } : {},
    },
  }
}

test("prepare only the selected speaker's final translations and keep internal direction private", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Crossing", "Bridge")
  project.characters = ["Ari", "Beth", "Cora"].map((name) => ({
    id: name,
    name,
    description: "",
    color: "#AABBCC",
    profile: { voice: "Private voice brief" },
  }))
  project.scenes[0].blocks = [
    line("a1", "Ari", "Primera línea", "final", "ES"),
    line("b1", "Beth", "Otra voz"),
    line("a2", "Ari"),
    line("a3", "Ari", "En revisión", "review"),
    line("a4", "Ari", "Fuera de la selección"),
    line("c1", "Cora", "Otro personaje"),
    line("a5", "Ari", "Última línea", "final", "eS"),
  ]
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "crossing.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(project)),
  })
  await button(dialog, "Import").click()
  await tab(page, "Dialogue").click()
  const grid = page.locator(".production-grid")
  await button(grid, "Translation · Source").click()
  await page.getByRole("menuitem", { name: "Español" }).click()
  for (const id of ["a1", "b1", "a2", "a3", "a5"])
    await grid.locator(`[data-line-id="${id}"] .pg-mark [data-slot="checkbox-control"]`).click()
  await expect(grid.locator(".pg-bulk")).toContainText("· 5")
  await button(grid, "Prepare recording").click()
  const desk = page.locator(".recording-workspace")
  await expect(desk.getByRole("checkbox", { name: "Limit to selected lines" })).toBeChecked()
  const speaker = desk.getByRole("combobox", { name: "Choose speaker" })
  await expect(speaker).toHaveValue("")
  await speaker.press("ArrowDown")
  await expect(page.getByRole("option")).toHaveText(["Ari", "Beth"])
  await page.getByRole("option", { name: "Ari", exact: true }).click()
  const lines = desk.locator(".rec-line")
  await expect(lines).toHaveCount(4)
  await expect(lines.nth(1)).toBeDisabled()
  await expect(lines.nth(2)).toBeDisabled()
  await expect(desk.locator(".rec-lines")).not.toContainText(/Source|En revisión/)
  await button(desk, "Add matching lines").click()
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  const whole = button(desk, "Entire script")
  const limit = desk.getByRole("checkbox", { name: "Limit to selected lines" })
  await expect(whole).toHaveCount(0)
  await limit.press("Space")
  await whole.click()
  const more = page.getByRole("dialog", { name: "Script lines", exact: true })
  await expect(more.locator(".rec-append-line")).toHaveCount(3)
  // Opening the full editor first must not depend on loading the paged reader's styles.
  await expect(more.locator(".rec-append-rows")).toHaveCSS("overflow-y", "auto")
  await expect(more.locator(".rec-append")).toHaveCSS("display", "grid")
  await expect(more.getByRole("checkbox", { name: /Primera línea/ })).toBeDisabled()
  await expect(more).not.toContainText(/En revisión|Otra voz|Otro personaje|Private/)
  await more.getByRole("searchbox", { name: "Search original or translation" }).fill("Source a4")
  await expect(more.locator(".rec-append-line")).toHaveText([/Fuera de la selección/])
  await more.getByRole("checkbox", { name: /Fuera de la selección/ }).press("Space")
  await expect(button(more, "Add · 1")).toBeEnabled()
  await button(more, "Cancel").click()
  await limit.press("Space")
  await expect(whole).toHaveCount(0)
  await expect(desk.locator(".rec-read")).toHaveCount(2)
  await expect(desk.getByLabel("Performer brief")).toHaveValue("")
  await desk.getByLabel("Public title").fill("Crosswind")
  await desk.getByLabel("Public role").fill("Keeper")
  await button(desk, "Read 1").click()
  await expect(desk.getByText("Copy from script · Private direction")).toBeVisible()
  for (const name of ["Direction", "Listener"])
    await expect(desk.getByLabel(name, { exact: true })).toHaveValue("")
  await button(desk, "Sessions").click()
  await button(dialog, "Cancel").click()
  await button(desk, "Preview sides").click()
  const preview = desk.locator(".rec-paper")
  await expect(preview.locator(".rec-spoken")).toHaveText(["Primera línea", "Última línea"])
  await expect(preview).not.toContainText(/Source|Private|Cora|Ari|Beth|Bridge|Crossing/)
})

test("a stale recording draft can be saved separately without replacing a newer edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Sample project").click()
  await tab(page, "Recording").click()
  const desk = page.locator(".recording-workspace")
  await button(desk, "Prepare recording · Mara Vale · 4 Lines").click()
  await button(desk, "Add matching lines").click()
  await desk.getByLabel("Internal session name").fill("Retakes")
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  const other = await page.context().newPage()
  await other.goto(page.url())
  await button(other, "The Last Signal").click()
  await tab(other, "Recording").click()
  await button(other, "Retakes").click()
  await other.getByLabel("Public title").fill("Second edit")
  await desk.getByLabel("Public title").fill("First edit")
  await button(desk, "Save draft").click()
  await expect(desk.locator(".rec-header")).toContainText("Saved")
  await button(other, "Save draft").click()
  await expect(other.getByRole("alert")).toContainText("The script or session changed elsewhere")
  await expect(other.getByLabel("Public title")).toHaveValue("Second edit")
  await button(other, "Save draft as").click()
  await expect(other.locator(".rec-header")).toContainText("Saved")
  await button(desk, "Sessions").click()
  for (const [name, title] of [
    ["Retakes – Copy", "Second edit"],
    ["Retakes", "First edit"],
  ]) {
    await button(desk, name).click()
    await expect(desk.getByLabel("Public title")).toHaveValue(title)
    await button(desk, "Sessions").click()
  }
})
