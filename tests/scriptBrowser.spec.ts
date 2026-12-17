import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

function script() {
  const p = makeProject("Tide Table", "Fog Bank")
  p.characters = [{ id: "a", name: "Dan", description: "", color: "#84cebe" }]
  p.scenes = Array.from({ length: 97 }, (_, n) => {
    const scene = makeScene(n === 0 ? "Fog Bank" : n === 86 ? "Signal Hill" : "Channel " + (n + 1))
    scene.notes = "Continuity notes for the sound team. ".repeat(83)
    scene.heading = n === 86 ? "EXT. CAFÉ – DAWN" : "INT. LIGHTHOUSE – NIGHT"
    scene.synopsis = "The radio falls silent. Dan has to decide whether to leave the lamp unattended."
    scene.status = n === 0 || n === 86 ? "review" : "draft"
    scene.blocks = [
      makeBlock("action", "A ripple passes under the door."),
      makeBlock("parenthetical", "into the radio", "a"),
      makeBlock("dialogue", "Can you hear me on channel " + (n + 1) + "?", "a"),
    ]
    return scene
  })
  p.scenes[0].choices = [
    { id: "signal", label: "Follow the signal", target: p.scenes[86].id, condition: "", effect: "" },
  ]
  return p
}
async function save(page: Page, project = script()): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action: "save", payload: { project } },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const read = (page: Page) => button(page, "Read script · Tide Table").click()
const panel = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
async function capture(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

test("read only the requested pages and scenes, follow a choice and return to filtered results", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await save(page)
  await button(page, "Refresh projects").click()
  const requests: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call") && r.method() === "POST") requests.push(r.postDataJSON().action)
  })
  await read(page)
  const dialog = panel(page)
  const body = dialog.locator(".read-chapter")
  await expect(body).toContainText("channel 1?")
  await expect(body.locator("b")).toHaveText("Dan")
  await expect(body).toContainText("(into the radio)")
  const rows = dialog.getByRole("option")
  await expect(rows).toHaveCount(40)
  await capture(page, "desktop")
  await button(dialog, "Next page of scenes").click()
  await expect(body).toContainText("channel 41?")
  await button(dialog, "Previous scene").click()
  await expect(body).toContainText("channel 40?")
  await button(dialog, "Next scene").click()
  await expect(body).toContainText("channel 41?")
  await rows.nth(4).click()
  await expect(body).toContainText("channel 45?")
  const query = dialog.getByRole("searchbox")
  await query.fill("absent")
  await expect(rows).toHaveCount(0)
  await expect(dialog.locator(".pg-right")).toContainText("No matches")
  await query.fill("cafe\u0301")
  await expect(body).toContainText("channel 87?")
  await button(dialog, "Clear").click()
  await expect(rows).toHaveCount(40)
  await button(dialog, "Status").click()
  await page.getByRole("menuitem", { name: "In review" }).click()
  await expect(rows).toHaveCount(2)
  await button(dialog, "Follow the signal").click()
  await expect(body).toContainText("channel 87?")
  await expect(rows).toHaveCount(17)
  await button(dialog, "Back").click()
  await expect(body).toContainText("channel 1?")
  await expect(rows).toHaveCount(2)
  await button(dialog, "Next scene").click()
  await expect(body).toContainText("channel 87?")
  expect(requests).toContain("scriptPage")
  expect(requests).toContain("scriptScene")
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
  await button(dialog, "Open scene in script").click()
  await expect(page.locator(".scene-title")).toHaveText("Signal Hill")
  expect(requests.filter((r) => r === "openProject")).toHaveLength(1)
})

test("a concurrent revision invalidates both panes and requires an explicit reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await save(page)
  await button(page, "Refresh projects").click()
  await read(page)
  const dialog = panel(page)
  await expect(dialog.locator(".read-chapter")).toContainText("channel 1?")
  project.scenes[0].blocks[2].text = "This is the second take."
  await save(page, project)
  await button(dialog, "Next scene").click()
  await expect(dialog.getByRole("alert")).toContainText("The script changed")
  await expect(dialog.getByRole("option")).toHaveCount(0)
  await expect(dialog.locator(".read-chapter")).toHaveCount(0)
  await button(dialog, "Load latest").click()
  await expect(dialog.locator(".read-chapter")).toContainText("second take")
  await page.setViewportSize({ width: 390, height: 700 })
  await button(dialog, "Scenes").click()
  const search = dialog.getByRole("searchbox")
  await search.fill("Signal Hill")
  await expect(dialog.getByRole("option")).toHaveCount(1)
  await capture(page, "narrow")
  const geometry = await search.evaluate((input) => {
    const group = input.closest(".search-field__group")!
    const icon = group.querySelector("svg")!.getBoundingClientRect()
    const field = input.getBoundingClientRect()
    return {
      width: icon.width,
      clearance: field.left + parseFloat(getComputedStyle(input).paddingLeft) - icon.right,
      offset: Math.abs(icon.top + icon.height / 2 - field.top - field.height / 2),
    }
  })
  expect(geometry.width).toBeGreaterThanOrEqual(12)
  expect(geometry.clearance).toBeGreaterThanOrEqual(3)
  expect(geometry.offset).toBeLessThan(2)
  await dialog.getByRole("option").click()
  await expect(dialog.locator(".read-chapter")).toBeVisible()
  await expect(dialog.locator(".read-chapter")).toContainText("channel 87?")
  await button(dialog, "Projects").click()
  await expect(dialog).toHaveCount(0)
})

test("a late scene response cannot replace a newer selection in the light theme", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await save(page)
  await button(page, "Refresh projects").click()
  await button(page, "Settings").click()
  const settings = page.getByRole("dialog")
  await settings.getByRole("button", { name: /Dark/ }).click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(settings, "Close").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await read(page)
  const dialog = panel(page)
  const text = dialog.locator(".read-chapter")
  await expect(text).toContainText("channel 1?")
  await capture(page, "light")
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  let called!: () => void
  const waiting = new Promise<void>((resolve) => {
    called = resolve
  })
  await page.route("**/api/call", async (route) => {
    const request = route.request().postDataJSON()
    if (request.action !== "scriptScene" || request.payload.position !== 1) return route.continue()
    const response = await route.fetch()
    called()
    await slow
    await route.fulfill({ response })
  })
  const lateReply = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/call")) return false
    const request = response.request().postDataJSON()
    return request.action === "scriptScene" && request.payload.position === 1
  })
  const rows = dialog.getByRole("option")
  try {
    await rows.nth(1).click()
    await waiting
    await expect(button(dialog, "Open scene in script")).toBeDisabled()
    await rows.nth(2).click()
    await expect(text).toContainText("channel 3?")
  } finally {
    release()
  }
  await (await lateReply).finished()
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await expect(text).toContainText("channel 3?")
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true")
})

test.describe("workspace library", () => {
  test.use({ managed: false })
  test("open a different project at the scene selected in the reader", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await expect(page.locator(".scene-title")).toBeVisible()
    await save(page)
    await button(page, "Projects").click()
    await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
    await read(page)
    const dialog = panel(page)
    await button(dialog, "Follow the signal").click()
    await expect(dialog.locator(".read-chapter")).toContainText("channel 87?")
    await button(dialog, "Open scene in script").click()
    await expect(page.locator(".scene-title")).toHaveText("Signal Hill")
  })
})
