import { expect, type Locator, type Page } from "@playwright/test"
import type { Project, Summary } from "../src/model"
import type { Listing, Stored, Template } from "../src/projectTemplates"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const story: Template = {
  format: "plotema-template-1",
  name: "Night train",
  description: "Two stops and a single connection.",
  outline: [
    { type: "scene", title: "Departure" },
    { type: "scene", title: "At the border" },
  ],
  start: 0,
  links: [{ from: 0, to: 1, label: "Show the ticket" }],
  storylines: [],
  lineFields: [],
  worldTemplates: [],
}
const conflict = "This template has changed. Reload the library before updating it."
const empty = "Save a starting point or reuse the structure of an existing project."
const edit = "Edit name and description"
const modal = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true })
const nameField = (form: Locator) => form.getByRole("textbox", { name: "Template name" })

function command(page: Page, actor: "editor" | "successor", action: string, payload: object) {
  const { origin } = new URL(page.url())
  return page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users[actor].username },
  })
}

async function call<T>(page: Page, action: string, payload: object): Promise<T> {
  const response = await command(page, "editor", action, payload)
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function library(page: Page) {
  await button(page, "New project").click()
  const desk = modal(page, "New project")
  await expect(button(desk, "Reload library")).toBeVisible()
  return desk
}

async function secondTab(page: Page) {
  const tab = await page.context().newPage()
  await tab.goto(new URL(page.url()).origin)
  return tab
}

async function readFile(page: Page, data: object) {
  const picker = page.waitForEvent("filechooser")
  await button(modal(page, "New project"), "Import template").click()
  const chooser = await picker
  await chooser.setFiles({
    name: "outline.plotema-template.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  })
}

test("the same account can reuse a saved template in another tab without sharing it with a project reviewer", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  const desk = await library(page)
  const tab = await secondTab(page)
  const second = await library(tab)
  await expect(second.getByText(empty)).toBeVisible()
  await page.bringToFront()
  await readFile(page, story)
  await expect(desk.getByText("Imported template")).toBeVisible()
  await button(desk, "Save template").click()
  const save = modal(page, "Save template")
  await expect(nameField(save)).toHaveValue(story.name)
  const name = "Two-stop episode"
  await nameField(save).fill(name)
  await button(save, "Save").click()
  await expect(button(desk, name)).toBeVisible()
  const [record] = await call<Listing[]>(page, "templateList", {})
  expect(record).toMatchObject({ name, description: story.description, version: 1 })
  expect(await call(page, "list", {})).toEqual([])

  await tab.bringToFront()
  await button(second, "Reload library").click()
  await button(second, name).click()
  await expect(second.getByText("At the border", { exact: true })).toBeVisible()
  await second.getByRole("textbox", { name: "Title" }).fill("The last ticket")
  await button(second, "Create").click()
  await expect(tab.locator(".scene-title")).toHaveText("Departure")
  const [project] = await call<Summary[]>(tab, "list", {})
  expect(project.title).toBe("The last ticket")
  const { id, revision } = project
  const saved = await call<Project>(tab, "get", { id })
  expect(saved.scenes.map((s) => s.title)).toEqual(["Departure", "At the border"])
  expect(saved.scenes[0].choices).toMatchObject([{ label: "Show the ticket", target: saved.scenes[1].id }])
  const { owner, version } = await call<{ owner: string; version: number }>(tab, "projectAccess", { id })
  await call(tab, "updateProjectAccess", {
    id,
    owner,
    version,
    members: [{ username: users.successor.username, access: "reviewer" }],
  })
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await expect(button(peer, project.title)).toBeVisible()
    const theirs = await library(peer)
    await expect(theirs.getByText(empty)).toBeVisible()
    await expect(button(theirs, name)).toHaveCount(0)
    const get = await command(peer, "successor", "templateGet", { id: record.id })
    expect(get.status()).toBe(404)
    expect(await get.text()).not.toContain(story.description)
    await button(theirs, "Use a project").click()
    await expect(theirs.getByText("No editable projects are available.")).toBeVisible()
    await expect(button(theirs, "Save template")).toBeDisabled()
    const extract = await command(peer, "successor", "templateExtract", {
      id,
      revision,
      name: "Review",
      description: "",
      outline: true,
      names: true,
      links: false,
      labels: false,
      storylines: false,
      lineFields: false,
      worldTemplates: false,
      sceneLabel: "Scene",
      groupLabel: "Group",
      choiceLabel: "Choice",
    })
    expect(extract.status()).toBe(403)
    expect(await extract.text()).not.toContain("At the border")
  } finally {
    await peer.close()
  }
})

test("a stale rename or deletion cannot overwrite a confirmed replacement from another tab", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id } = await call<Stored>(page, "templateSave", { template: story })
  const read = () => call<Stored>(page, "templateGet", { id })
  const desk = await library(page)
  await button(desk, story.name).click()
  await button(desk, edit).click()
  const local = modal(page, edit)
  await nameField(local).fill("Leave at midnight")
  const tab = await secondTab(page)
  await tab.bringToFront()
  const remote = await library(tab)
  await button(remote, "Blank project").click()
  await button(remote, "Save template").click()
  const save = modal(tab, "Save template")
  const search = save.getByRole("combobox", { name: "Saved templates" })
  await search.click()
  await search.press("ControlOrMeta+a")
  await search.pressSequentially(story.name)
  await tab.getByRole("option", { name: story.name, exact: true }).click()
  const update = button(save, "Update template")
  await expect(update).toBeDisabled()
  await save.getByRole("checkbox", { name: "Update template · " + story.name }).press("Space")
  await update.click()
  await expect(save).toBeHidden()
  const replaced = await read()
  expect(replaced).toMatchObject({ version: 2, template: { name: story.name, links: [] } })
  expect(replaced.template.outline).toHaveLength(1)

  await page.bringToFront()
  await button(local, "Save").click()
  await expect(local.getByRole("alert")).toHaveText(conflict)
  await expect(nameField(local)).toHaveValue("Leave at midnight")
  expect(await read()).toEqual(replaced)
  await button(local, "Cancel").click()
  await button(desk, "Reload library").click()
  await expect(desk.getByText(replaced.template.description)).toBeVisible()
  await button(desk, "Delete template").click()
  const remove = modal(page, "Delete template")
  await expect(remove.getByText(story.name)).toBeVisible()
  await tab.bringToFront()
  await button(remote, edit).click()
  const rename = modal(tab, edit)
  const revised = "Station prologue"
  await nameField(rename).fill(revised)
  await button(rename, "Save").click()
  await expect(button(remote, revised)).toBeVisible()
  await page.bringToFront()
  await button(remove, "Delete").click()
  await expect(remove.getByRole("alert")).toHaveText(conflict)
  expect(await read()).toMatchObject({ version: 3, template: { name: revised } })
  await button(remove, "Cancel").click()
  await button(desk, "Reload library").click()
  await expect(button(desk, revised)).toBeVisible()
  await button(desk, "Delete template").click()
  await expect(remove.getByText(revised)).toBeVisible()
  await button(remove, "Delete").click()
  await expect(desk.getByText(empty)).toBeVisible()
  expect(await call(page, "templateList", {})).toEqual([])
})

test("refreshing after a concurrent replacement keeps the extraction and requires fresh confirmation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id, version } = await call<Stored>(page, "templateSave", { template: story })
  await button(page, "Sample project").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Save as project template", exact: true }).click()
  const source = modal(page, "Save as project template")
  await source.getByText("Group and scene titles", { exact: true }).click()
  await expect(source.locator(".pt-paper")).toContainText("The Night Watch")
  await button(source, "Save template").click()
  const save = modal(page, "Save template")
  const choose = async (name: string) => {
    const field = save.getByRole("combobox", { name: "Saved templates" })
    await field.click()
    await field.press("ControlOrMeta+a")
    await field.pressSequentially(name)
    await page.getByRole("option", { name, exact: true }).click()
  }
  await choose(story.name)
  const description = save.getByRole("textbox", { name: "Description" })
  await description.fill("Keep the original scene titles")
  const update = button(save, "Update template")
  await save.getByRole("checkbox").press("Space")
  const newer = "Delayed departure"
  await call(page, "templateSave", { id, version, template: { ...story, name: newer } })
  await update.click()
  await expect(save.getByRole("alert")).toHaveText(conflict)
  await button(save, "Reload library").click()
  await expect(update).toHaveCount(0)
  await choose(newer)
  await expect(description).toHaveValue("Keep the original scene titles")
  await expect(update).toBeDisabled()
  await save.getByRole("checkbox").press("Space")
  await update.click()
  await expect(source).toHaveCount(0)
  const final = await call<Stored>(page, "templateGet", { id })
  expect(final.version).toBe(3)
  expect(final.template.name).toBe(newer)
  expect(final.template.description).toBe("Keep the original scene titles")
  expect(JSON.stringify(final.template.outline)).toContain("The Night Watch")
})

test("unknown fields in an imported scene are rejected without showing or storing private text", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const desk = await library(page)
  const marker = "Producer-only notes for the train sequence"
  const invalid = { ...story, outline: [{ ...story.outline[0], notes: marker }, story.outline[1]] }
  const rejected = page.waitForResponse(
    (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === "templateImport",
  )
  await readFile(page, invalid)
  const response = await rejected
  expect(response.status()).toBe(400)
  expect(await response.text()).not.toContain(marker)
  await expect(desk.getByRole("alert")).toHaveText(
    "Choose a Plotema project template in JSON format, up to 2 MiB.",
  )
  await expect(desk).not.toContainText(marker)
  await expect(desk).not.toContainText(story.description)
  await readFile(page, story)
  await expect(desk.getByText("Imported template")).toBeVisible()
  await expect(desk.getByRole("alert")).toHaveCount(0)
  await expect(desk.getByText(story.description)).toBeVisible()
  await button(desk, "Cancel").click()
  expect(await call(page, "templateList", {})).toEqual([])
  expect(await call(page, "list", {})).toEqual([])
})
