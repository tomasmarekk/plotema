import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const language = (page: Page, code: string) => expect(page.locator("html")).toHaveAttribute("lang", code)
const pack = (code: string) => new RegExp("/locale-" + code + "(?:-[^/]+)?\\.js(?:\\?|$)")

test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => {
    throw error
  })
})

test("startup loads only English and the saved language, recovering after a failed request", async ({
  page,
}) => {
  const requested: string[] = []
  page.on("request", (request) => {
    const file = new URL(request.url()).pathname.split("/").pop()!
    if (file.startsWith("locale-")) requested.push("/" + file)
  })
  await page.addInitScript(() => {
    if (!localStorage.getItem("preferences"))
      localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" }))
  })
  await page.route(pack("fr"), (route) => route.abort(), { times: 1 })
  await page.goto("/")
  await expect(button(page, "Sign in")).toBeVisible()
  await language(page, "en")
  expect(requested).toEqual([expect.stringMatching(pack("en")), expect.stringMatching(pack("fr"))])
  await page.reload()
  await language(page, "fr")
  await expect(button(page, "Se connecter")).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
})

test("a late pack cannot replace the last selection or remount an open editor", async ({ page }) => {
  await page.goto("/")
  await page.getByLabel("Workspace password").fill(process.env.PLOTEMA_TEST_SECRET!)
  await button(page, "Sign in").click()
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "New project" }).click()
  // Other browser projects may have opened an earlier draft on the same server.
  const title = "Language switching " + randomUUID().slice(0, 8)
  await page.getByRole("dialog").getByLabel("Title").fill(title)
  await button(page, "Create").click()
  await expect(page.locator(".project-select")).toContainText(title)
  const paragraph = page.locator(".manuscript .paragraph textarea").first()
  const original = await paragraph.elementHandle()
  await paragraph.fill("The door opens.")

  let release!: () => void
  const pending = new Promise<void>((resolve) => (release = resolve))
  const german = pack("de")
  await page.route(german, async (route) => {
    await pending
    await route.continue()
  })
  const started = page.waitForRequest(german)
  await button(page, "Settings").click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /^English / }).click()
  await page.getByRole("option", { name: "Deutsch" }).click()
  await started
  await language(page, "en")
  await dialog.getByRole("button", { name: /^Deutsch / }).click()
  await page.getByRole("option", { name: "Español" }).click()
  await language(page, "es")
  const finished = page.waitForEvent("requestfinished", (request) => german.test(request.url()))
  release()
  await finished
  await dialog.getByRole("button", { name: /^Español / }).press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(button(page, "Ajustes")).toBeVisible()
  await language(page, "es")
  expect(await original.evaluate((el) => el.isConnected)).toBe(true)
  await expect(paragraph).toHaveValue("The door opens.")

  // HeroUI supplies the trigger's accessible name independently of the field label.
  await page.getByRole("article").getByRole("button", { name: "Añadir opción", exact: true }).click()
  await expect(button(page, "Mostrar sugerencias Escena de destino")).toBeVisible()
})
