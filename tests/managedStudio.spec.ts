import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject } from "../src/model"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function projects(page: Page) {
  await button(page, "Projects").click()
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
