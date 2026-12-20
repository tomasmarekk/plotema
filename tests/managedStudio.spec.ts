import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject } from "../src/model"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function projects(page: Page) {
  await page.getByRole("button", { name: /^Projects · .+/ }).click()
  await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()
}

test("search, sort and reopen archived projects across multiple pages", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const origin = new URL(page.url()).origin
  for (let n = 1; n <= 32; n++) {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: {
        username: users.editor.username,
        action: "save",
        payload: { project: makeProject("Episode " + n, "Opening " + n) },
      },
    })
    expect(response.ok()).toBe(true)
  }
  await button(page, "Refresh projects").click()
  const rows = page.locator(".project-link")
  await expect(rows).toHaveCount(30)
  await expect(rows.first()).toHaveText("Episode 32")
  await page.getByRole("columnheader", { name: /Project name/ }).click()
  await expect(rows.first()).toHaveText("Episode 1")
  await expect(rows.nth(9)).toHaveText("Episode 10")
  await button(page, "Next page").click()
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toHaveText("Episode 31")
  const search = page.getByLabel("Find projects")
  await search.fill("EPISODE 12")
  await expect(rows).toHaveCount(1)
  await button(page, "Archive · Episode 12").click()
  await button(page.getByRole("dialog"), "Archive").click()
  await expect(rows).toHaveCount(0)
  await button(page, "Archived").click()
  await expect(rows).toHaveCount(1)
  await button(page, "Unarchive · Episode 12").click()
  await expect(page.locator(".scene-title")).toHaveText("Opening 12")
  await projects(page)
  await button(page, "Duplicate · Episode 12").click()
  await expect(page.getByRole("radio", { name: "Full editor" })).toBeChecked()
  await button(page, "Create copy").click()
  await expect(page.locator(".project-select")).toContainText("Episode 12 – Copy")
  await projects(page)
  await search.fill("episode 12")
  await expect(rows).toHaveCount(2)
})

test("a private screenplay import and its project controls fit the light theme on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const form = page.getByRole("dialog")
  await form
    .locator("input[type=file]")
    .setInputFiles({
      name: "Slipping past the old railway station.fountain",
      mimeType: "text/plain",
      buffer: Buffer.from("INT. STATION - DAY\n\nThe platform clock stops.\n"),
    })
  await button(form, "Import").click()
  await expect(page.locator(".manuscript .paragraph textarea").first()).toHaveValue(
    "The platform clock stops.",
  )
  await projects(page)
  await button(page, "Settings").click()
  await form.getByRole("button", { name: /Dark/ }).click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(form, "Close").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await page.setViewportSize({ width: 390, height: 810 })
  const title = "Slipping past the old railway station"
  await expect(button(page, title)).toBeInViewport()
  await expect(button(page, "Archive · " + title)).toBeInViewport()
  await page.screenshot({ path: "target/managed-light.png", animations: "disabled" })
  await button(page, "Project access · " + title).click()
  await expect(form.getByLabel("Find people")).toBeVisible()
  expect(await form.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await button(form, "Add · Sam Lee").click()
  await expect(button(form, "Remove · Sam Lee")).toBeInViewport()
  await button(form, "Save changes").click()
  await expect(form).toHaveCount(0)
})

test("paged library creates a new script, changes format and restores the original", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "New project").click()
  const desk = page.getByRole("dialog", { name: "New project", exact: true })
  const paged = desk.getByRole("checkbox", { name: "Paged script" })
  await expect(paged).not.toBeChecked()
  await desk.getByRole("textbox", { name: /^Title\*?$/ }).fill("The watch")
  await desk.getByLabel("Opening action").fill("Only one light shines.")
  await desk.getByText("Paged script", { exact: true }).click()
  await expect(paged).toBeChecked()
  await button(desk, "Create").click()
  const reader = page.locator(".script-browser")
  await expect(reader.locator(".read-chapter")).toContainText("Only one light shines.")
  await button(reader, "Projects").click()
  await button(page, "Duplicate · The watch").click()
  const dialog = page.getByRole("dialog", { name: "Duplicate", exact: true })
  await expect(dialog.getByRole("radio", { name: "Paged script" })).toBeChecked()
  await expect(dialog.locator(".sf-size")).toContainText("Scenes 1")
  const title = dialog.getByRole("textbox", { name: "Project name" })
  await title.fill("   ")
  await expect(button(dialog, "Create copy")).toBeDisabled()
  await title.fill("Production draft")
  await dialog.getByText("Full editor", { exact: true }).click()
  await expect(dialog.getByRole("radio", { name: "Full editor" })).toBeChecked()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/format.png", animations: "disabled" })
  await button(dialog, "Create copy").click()
  await expect(page.locator(".project-select")).toContainText("Production draft")
  const line = page.locator(".manuscript .paragraph textarea").first()
  await expect(line).toHaveValue("Only one light shines.")
  await line.fill("A different signal.")
  await line.press("Control+s")
  await projects(page)
  await button(page, "Duplicate · Production draft").click()
  await title.fill("Location notes")
  await dialog.getByText("Paged script", { exact: true }).click()
  await button(dialog, "Create copy").click()
  await expect(reader.locator(".read-chapter")).toContainText("A different signal.")
  await button(reader, "Projects").click()
  await button(page, "Archive · The watch").click()
  await button(page.getByRole("dialog", { name: "Archive" }), "Archive").click()
  await expect(button(page, "The watch")).toHaveCount(0)
  await button(page, "Archived").click()
  await button(page, "Unarchive · The watch").click()
  await expect(reader.locator(".read-chapter")).toContainText("Only one light shines.")
  await expect(reader.locator(".pg-head")).toContainText("Revision 3")
  await button(reader, "Projects").click()
  await expect(page.locator(".project-link")).toHaveCount(3)
})
