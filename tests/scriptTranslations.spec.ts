import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene } from "../src/model"
import { button, test } from "./accountServer"

function work() {
  const project = makeProject("Night Watch", "The north pier")
  project.id = "watch"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  const first = project.scenes[0]
  first.id = "pier"
  first.blocks = [
    { ...makeBlock("action", "A green light blinks across the harbour."), id: "light" },
    {
      ...makeBlock("dialogue", "Wait for {name}.", "lia"),
      id: "wait",
      meta: {
        voice: "recorded",
        listener: "ben",
        direction: "Under her breath",
        translations: { it: { text: "Aspetta {name}.", status: "final" } },
      },
    },
    ...[
      "Do you hear the bell?",
      "It stopped at midnight.",
      "Someone is still out there.",
      "Could be a fishing boat.",
      "No. The engine sounds wrong.",
      "Where is the launch?",
      "On the far side of the pier.",
      "Then we have time.",
      "You have the keys, right?",
    ].map((text, i) => ({ ...makeBlock("dialogue", text, i % 2 ? "lia" : "ben"), id: "radio" + i })),
  ]
  const last = makeScene("The ferry")
  last.id = "ferry"
  last.blocks = [{ ...makeBlock("dialogue", "Last call.", "ben"), id: "last" }]
  first.choices = [{ id: "board", label: "Board the ferry", target: "ferry", condition: "", effect: "" }]
  project.scenes.push(last)
  const head = {
    format: "plotema-script/1",
    sceneCount: project.scenes.length,
    project: { ...project, scenes: [] },
  }
  return [head, ...project.scenes].map((row) => JSON.stringify(row)).join("\n")
}

test.use({ pagedScript: work(), trace: "off", video: "off", screenshot: "off" })
const reader = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
const desk = (page: Page) => page.getByRole("dialog", { name: "Translate scene", exact: true })
const target = (page: Page, id: string) => desk(page).getByLabel("Translation · " + id, { exact: true })
const language = (page: Page) => page.getByRole("combobox", { name: "Target language" })
async function open(page: Page) {
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await expect(reader(page).locator(".read-chapter")).toContainText("Wait for {name}.")
}
async function choose(page: Page, id: string, status: string) {
  await button(desk(page), "Translation status · " + id).click()
  await page.getByRole("menuitem", { name: status, exact: true }).click()
}

test("translate across pages, review placeholders and find a saved choice by its translation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await button(reader(page), "Translate scene").click()
  await expect(target(page, "wait")).toHaveValue("Aspetta {name}.")
  await language(page).fill("fr-CA")
  await target(page, "wait").fill("Attends.")
  await expect(language(page)).toBeDisabled()
  await choose(page, "wait", "Final")
  await button(desk(page), "Save changes · 1").click()
  await expect(desk(page).getByRole("alert")).toContainText("placeholders")
  await target(page, "wait").fill("Attends {name}.")
  await choose(page, "wait", "Final")
  await button(desk(page), "Next page").click()
  await target(page, "board").fill("Embarquer sur le traversier")
  await choose(page, "board", "In review")
  await button(desk(page), "Cancel").click()
  await button(desk(page), "Keep editing").click()
  await button(desk(page), "Previous page").click()
  await expect(target(page, "wait")).toHaveValue("Attends {name}.")
  await button(desk(page), "Save changes · 2").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
  await reader(page).getByRole("tab", { name: "Script text" }).click()
  await button(reader(page), "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await language(page).fill("FR-ca")
  await filters.locator(".select__trigger").first().click()
  await page.getByRole("option", { name: "In review", exact: true }).click()
  await button(filters, "Show results").click()
  const results = reader(page).locator(".pg-list")
  await expect(results.getByRole("option")).toHaveCount(1)
  await reader(page).getByRole("searchbox").fill("TRAVERSIER")
  await expect(results.locator("mark")).toHaveText("traversier")
  await expect(reader(page).locator('[data-selected-choice="true"]')).toContainText("Board the ferry")
  await button(reader(page), "Translate scene").click()
  await expect(target(page, "board")).toHaveValue("Embarquer sur le traversier")
  await choose(page, "board", "Final")
  await button(desk(page), "Save changes · 1").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(reader(page).locator(".pagination")).toContainText("0")
  await expect(results.getByRole("option")).toHaveCount(0)
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("openProject")
})

test("a second session cannot replace a translation after a concurrent save", async ({
  page,
  browser,
  signIn,
}) => {
  const other = await browser.newPage()
  try {
    await signIn(page, "editor")
    await signIn(other, "editor")
    for (const p of [page, other]) {
      await open(p)
      await button(reader(p), "Translate scene").click()
      await expect(target(p, "wait")).toHaveValue("Aspetta {name}.")
    }
    await target(other, "wait").fill("Resta qui, {name}.")
    await target(page, "wait").fill("Fermati, {name}.")
    await button(desk(page), "Save changes · 1").click()
    await expect(desk(page)).toHaveCount(0)
    await button(desk(other), "Save changes · 1").click()
    await expect(desk(other).getByRole("alert")).toContainText("The scene changed")
    await expect(target(other, "wait")).toHaveValue("Resta qui, {name}.")
    await expect(button(desk(other), "Copy changes")).toBeVisible()
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "wait")).toHaveValue("Fermati, {name}.")
  } finally {
    await other.close()
  }
})

test("reviewers can search target strings but have no translation editor", async ({ page, signIn }) => {
  await signIn(page, "reviewer")
  await expect(reader(page).locator(".read-chapter")).toContainText("Wait for {name}.")
  await reader(page).getByRole("tab", { name: "Script text" }).click()
  await button(reader(page), "Paragraph filters").click()
  await language(page).fill("it")
  await page.getByRole("option", { name: "it", exact: true }).click()
  await button(page.getByRole("dialog", { name: "Paragraph filters", exact: true }), "Show results").click()
  await reader(page).getByRole("searchbox").fill("Aspetta")
  await expect(reader(page).locator(".pg-list mark")).toHaveText("Aspetta")
  await expect(button(reader(page), "Translate scene")).toHaveCount(0)
})

test("keep the full save control visible and open a scene's unfinished queue in light mode", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await signIn(page, "editor")
  await open(page)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await button(reader(page), "Translate scene").click()
  await target(page, "light").fill("Un lampo verde.")
  const save = button(desk(page), "Save changes · 1")
  for (const width of [1280, 810, 420]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(save).toBeInViewport({ ratio: 1 })
    expect(await desk(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await button(desk(page), "Undo · light").click()
  await desk(page).locator(".select__trigger").click()
  await page.getByRole("option", { name: "Unfinished", exact: true }).click()
  await expect(desk(page)).toContainText("Matching strings · 11")
  await button(desk(page), "Find across script").click()
  await expect(reader(page).locator(".pg-list").getByRole("option")).toHaveCount(12)
  await expect(reader(page).locator(".pg-list")).not.toContainText("Aspetta")
  await expect(reader(page).locator(".pg-list")).toContainText("Last call.")
})
