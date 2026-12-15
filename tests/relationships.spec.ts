import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1540, height: 1010 },
})

async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true })
async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_QA_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/rel-" + name + ".png", animations: "disabled" })
}

async function map(page: Page) {
  await tab(page, "Characters").click()
  await button(page, "Relationship map").click()
  const desk = page.locator(".rel-desk")
  await expect(desk).toBeVisible()
  return desk
}
test("compare incoming histories and replay a validated witness without changing the manuscript", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  const desk = await map(page)
  await expect(desk.locator(".rm-person")).toHaveCount(2)
  const eli = desk.locator(".rm-person").filter({ hasText: "Eli Ward" })
  await eli.click()
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("Younger sister")
  await shot(page, "map")
  await button(desk, "Next scene").click()
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("Believes him")
  await expect(eli).toHaveAccessibleName(/Believes him/)
  await button(desk, "Next scene").click()
  await expect(eli).toHaveAccessibleName(/Suspects a trap/)
  await button(desk, "Next scene").click()
  await button(desk, "Compare paths").click()
  const rows = desk.locator(".rel-witness")
  await expect(rows).toHaveCount(2)
  const warm = rows.filter({ hasText: "Believes him" })
  const tense = rows.filter({ hasText: "Suspects a trap" })
  await button(warm, "View path · 2").click()
  await button(tense, "View path · 2").click()
  await expect(warm).toContainText("Answer the call")
  await expect(tense).toContainText("Check the logbook")
  await expect(button(tense, "Play")).toBeVisible()
  await button(warm, "Show on map").click()
  await expect(eli).toHaveAccessibleName(/Believes him/)
  await expect(desk.getByRole("slider", { name: "On this path" })).toHaveValue("2")
  await button(desk, "Next scene").click()
  await expect(eli).toHaveAccessibleName(/Believes him/)
  await expect(desk.locator(".rm-person").filter({ hasText: "Ida Finch" })).toHaveAccessibleName(
    /Breaks her silence/,
  )
  await shot(page, "paths")
  await button(tense, "Show on map").click()
  await expect(eli).toHaveAccessibleName(/Suspects a trap/)
  await button(desk, "Script order").click()
  for (const [witness, yes, no] of [
    [warm, "Believes him", "Suspects a trap"],
    [tense, "Suspects a trap", "Believes him"],
  ] as const) {
    await button(witness, "Play").click()
    const player = page.locator(".player")
    const summary = player.locator(".rel-played")
    await expect(summary).toContainText(yes)
    await expect(summary).not.toContainText(no)
    await expect(summary).toContainText("Breaks her silence")
    await button(player, "Back").click()
    await expect(summary).not.toContainText("Breaks her silence")
    await button(player, "Back").click()
    await expect(summary).toContainText("Younger sister")
    await button(player, "Replay this path").click()
    await expect(summary).toContainText(yes)
    await button(player, "Back to map").click()
    await expect(rows).toHaveCount(2)
  }
  await expect(button(warm, "Play")).toBeVisible()
  const original = await invoke(page, "get", { id: project.id })
  expect(original.revision).toBe(project.revision)
})
test("write a change from the script, edit its tone on the map and export its history after reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  const modal = page.getByRole("dialog")
  await page.locator(".script-pane .paragraph.dialogue textarea").first().click()
  await tab(page, "Character").click()
  const context = page.locator(".cast-context .rel-scene")
  await button(context, "Add turning point · Mara Vale → Eli Ward").click()
  await expect(modal.getByRole("combobox", { name: "Scene" })).toHaveValue(/The Night Watch/)
  await modal.getByRole("textbox", { name: "Turning point" }).fill("Hears a stranger")
  await modal.getByRole("radio", { name: "Tense" }).click()
  await modal.getByRole("textbox", { name: "Description" }).fill("First contact")
  await button(modal, "Save").click()
  await expect(context).toContainText("Hears a stranger")
  const desk = await map(page)
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("Hears a stranger")
  await button(desk, "Edit turning point · Hears a stranger").click()
  await modal.getByRole("textbox", { name: "Turning point" }).fill("=Hears a stranger")
  await modal.getByRole("radio", { name: "Mixed" }).click()
  await shot(page, "edit")
  await button(modal, "Save").click()
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("Mixed")
  await expect
    .poll(
      async () =>
        (await invoke(page, "get", { id: project.id })).relationships?.[0].turns?.find(
          (x) => x.sceneId === "watch",
        )?.tone,
    )
    .toBe("mixed")
  await page.reload()
  await button(page, project.title).click()
  await map(page)
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("=Hears a stranger")
  const download = page.waitForEvent("download")
  await button(desk, "Export relationship history (CSV)").click()
  const csv = await readFile(await (await download).path(), "utf8")
  expect(csv).toContain(`"'=Hears a stranger","Mixed","First contact"`)
  expect(csv).not.toContain(project.characters[0].profile!.backstory)
  await button(desk, "Edit turning point · =Hears a stranger").click()
  await button(modal, "Delete turning point").click()
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(desk.locator(".rel-moment[aria-current]")).toContainText("Younger sister")
})
test("a structurally possible route is labelled locked if a required choice cannot be taken", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[0].choices[0].condition = "unavailable"
  await enter(page, p)
  const desk = await map(page)
  const picker = desk.getByRole("combobox", { name: "Choose a scene" })
  await picker.fill("Footsteps")
  await page.getByRole("option", { name: /Footsteps Below/ }).click()
  await button(desk, "Compare paths").click()
  const row = desk.locator(".rel-witness").filter({ hasText: "Believes him" })
  await button(row, "View path · 2").click()
  await expect(row).toContainText("Choice locked")
  await expect(button(row, "Play")).toHaveCount(0)
})

test("a narrow map scrolls to the comparison and back to the selected path", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, example())
  const desk = await map(page)
  await page.setViewportSize({ width: 390, height: 700 })
  const picker = desk.getByRole("combobox", { name: "Choose a scene" })
  await picker.fill("Footsteps")
  await page.getByRole("option", { name: /Footsteps Below/ }).click()
  await button(desk, "Compare paths").click()
  const row = desk.locator(".rel-witness").filter({ hasText: "Believes him" })
  await expect(row).toBeInViewport()
  await button(row, "View path · 2").click()
  await button(row, "Show on map").click()
  await expect(desk.locator(".rel-canvas")).toBeInViewport({ ratio: 0.98 })
  await expect(desk.locator(".rel-body")).toHaveJSProperty("scrollTop", 0)
})
