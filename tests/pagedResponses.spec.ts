import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
const desk = (page: Page) => page.getByRole("dialog", { name: "Reactive dialogue", exact: true })
const source = "The northbound train is leaving."
const last = "Meet me at the final stop. 東京"
async function setup(page: Page) {
  const project = makeProject("Departure board", "Tracks")
  project.characters = [{ id: "host", name: "Lee", description: "", color: "#84cebe" }]
  project.outline = [{ type: "scene", id: project.scenes[0].id }]
  project.scenes[0].blocks = [makeBlock("dialogue", source, "host")]
  project.responses = [
    {
      id: "arrival",
      key: "Station.Arrive",
      policy: "ordered",
      description: "",
      cooldownMs: 0,
      variants: [
        { id: "welcome", lineIds: [project.scenes[0].blocks[0].id], priority: 0, cooldownMs: 0, once: false },
      ],
    },
  ]
  const saved = await request(page, "save", { project })
  const { id, title, revision } = saved
  const baseline = await request<{ testId: string }>(page, "responseTestSave", {
    id,
    revision,
    name: "Morning run",
    trace: JSON.stringify({ seed: 1, steps: [{ key: "Station.Arrive", atMs: 0, values: {} }] }),
  })
  const notes = growCastProject(saved)
  for (const [i, scene] of saved.scenes.entries()) {
    if (i > 0) scene.blocks = [makeBlock("dialogue", i === 518 ? last : "Platform announcement " + i, "host")]
  }
  const ending = saved.scenes.at(-1)!.blocks[0].id
  await request(page, "expandScript", { id, revision, project: saved })
  return { id, title, notes, ending, first: saved.scenes[0].blocks[0].id, baseline }
}
async function open(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Reactive dialogue").click()
  await expect(desk(page).locator(".rs-quote").first()).toHaveText(source)
}
async function create(page: Page, key: string) {
  await button(desk(page), "New event").first().click()
  const form = page.getByRole("dialog").last()
  await form.getByRole("textbox", { name: "Event key" }).fill(key)
  await button(form, "Create").click()
  await expect(desk(page).locator(".rs-heading h2")).toHaveText(key)
}

test("compose a cross-page exchange, rehearse and deliver it, then return to the same full project", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const { id, title, notes, ending, first, baseline } = await setup(page)
  const calls: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) calls.push(r.postDataJSON().action)
  })
  await open(page, title)
  const panel = desk(page)
  await create(page, "Station.Return")
  await button(panel, "Add response").first().click()
  const form = page.getByRole("dialog", { name: "Add response", exact: true })
  const choices = form.locator(".rs-options")
  const search = form.getByLabel("Find dialogue or a speaker")
  await expect(choices.locator("button")).toHaveCount(24)
  await button(form, "Next page of matches").click()
  await expect(choices.locator("button").first()).toContainText("Platform announcement 24")
  await button(form, "Previous page of matches").click()
  await expect(choices.locator("button").first()).toContainText(source)
  await search.fill("東京")
  await choices.locator("button").filter({ hasText: last }).click()
  await search.fill("Tracks")
  await choices.locator("button").filter({ hasText: source }).click()
  await expect(form.locator(".rs-chosen")).toHaveCount(2)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/picker-" + browserName + ".png" })
  await button(form, "Add effect").click()
  const variable = page.getByRole("dialog", { name: "New variable", exact: true })
  await variable.getByLabel("Name", { exact: true }).fill("Bell count")
  await button(variable, "Create").click()
  await expect(form.locator(".rule-effect")).toContainText("Bell count")
  await button(form, "Add").click()
  await expect(panel.locator(".rs-quote")).toHaveText(last)
  await button(panel, "Rehearse").click()
  await button(panel, "Fire event").click()
  await expect(panel.locator(".rs-played p")).toHaveText([last, source])
  await expect(panel.locator(".rs-project")).toContainText("#3")
  await button(panel, "Responses").click()
  await button(panel, "Undo").click()
  await expect(panel.locator(".rs-list .rs-quote")).toHaveCount(0)
  await button(panel, "Redo").click()
  await expect(panel.locator(".rs-quote")).toHaveText(last)
  await expect(button(panel, "Save")).toBeDisabled()
  await button(panel, "Export responses").click()
  const delivery = page.getByRole("dialog", { name: "Export responses", exact: true })
  await expect(delivery.locator(".rsd-issue strong")).toHaveText([
    "Source needs approval",
    "Source needs approval",
  ])
  await expect(button(delivery, "Save response bank")).toBeDisabled()
  await delivery.getByRole("checkbox", { name: "Require approved dialogue and translations" }).press("Space")
  await expect(button(delivery, "Save response bank")).toBeEnabled()
  const download = page.waitForEvent("download")
  await button(delivery, "Save response bank").click()
  const bank = JSON.parse(await readFile(await (await download).path(), "utf8"))
  expect(bank.events[0].variants[0].lineIds).toEqual([ending, first])
  expect(bank.lines.map((l: { text: string }) => l.text)).toEqual([last, source])
  await button(delivery, "Close").click()
  await button(panel, "Close").click()
  await expect(panel).toHaveCount(0)
  await button(page.locator(".pg-head"), "Reactive dialogue").click()
  await panel.locator(".rs-event-list button").filter({ hasText: "Station.Return" }).click()
  await expect(panel.locator(".rs-quote")).toHaveText(last)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/desk-" + browserName + ".png" })
  await button(panel, "Open source line · 1").click()
  await expect(panel).toHaveCount(0)
  await expect(page.getByText(last, { exact: true }).first()).toBeVisible()
  expect(calls).not.toContain("get")
  expect(calls).not.toContain("save")
  await request(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await request(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.variables?.map((v) => v.name)).toEqual(["Bell count"])
  expect(full.responses![1].variants[0].logic?.effects[0].variable).toBe(full.variables![0].id)
  expect(full.responses![1].variants[0].lineIds).toEqual([ending, first])
  expect(
    await request(page, "responseTestRun", {
      id,
      revision: full.revision,
      test: { testId: baseline.testId, version: 1 },
    }),
  ).toEqual({ changes: [], initial: null })
})

test("protect a stale draft and enforce project access on response pages", async ({
  page,
  signIn,
  browser,
}) => {
  test.setTimeout(85000)
  await signIn(page, "editor")
  const { id, title, notes } = await setup(page)
  const version = async () => (await request<{ version: number }>(page, "projectAccess", { id })).version
  const grant = async (access: string) =>
    request(page, "updateProjectAccess", {
      id,
      version: await version(),
      owner: users.editor.username,
      members: [{ username: users.successor.username, access }],
    })
  await grant("editor")
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await open(peer, title)
    await grant("reviewer")
    for (const fields of [{}, { linked: true }, { query: "Lee" }]) {
      const { origin } = new URL(peer.url())
      const denied = await peer.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: {
          username: users.successor.username,
          action: "scriptResponses",
          payload: { id, revision: 2, ...fields },
        },
      })
      expect([403, 404]).toContain(denied.status())
      expect(await denied.text()).not.toContain(source)
    }
  } finally {
    await peer.close()
  }
  await page.bringToFront()
  await open(page, title)
  await create(page, "Station.Extra")
  await request(page, "saveScriptCards", { id, revision: 2, notes: notes.slice(0, 1) })
  await button(desk(page), "Save").click()
  await expect(desk(page).getByRole("alert")).toContainText("The project changed")
  await button(desk(page), "Copy changes").click()
  const recovery = page.getByRole("dialog").last()
  const patch = JSON.parse(await recovery.getByRole("textbox").inputValue())
  expect(patch.revision).toBe(2)
  expect(patch.responses.changed.map((e: { key: string }) => e.key)).toEqual(["Station.Extra"])
  expect(patch.scenes).toBeUndefined()
  await button(recovery, "Close").click()
  await button(desk(page), "Close").click()
  await button(page.getByRole("dialog").last(), "Discard draft").click()
  await expect(desk(page)).toHaveCount(0)
  const current = await request(page, "scriptResponses", { id, revision: 3 })
  expect(current.responses!.map((e) => e.key)).toEqual(["Station.Arrive"])
})

test("carry selected production lines and a saved writer revision into the response form", async ({
  page,
  signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { title, first } = await setup(page)
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Dialogue").click()
  const grid = page.getByRole("dialog", { name: "Dialogue", exact: true })
  const pick = grid.locator("[data-line-id]").nth(1).getByRole("checkbox")
  await pick.press("Space")
  await button(grid, "Use in reactive dialogue").click()
  const panel = desk(page)
  await expect(panel.locator(".rs-source")).toContainText("Platform announcement 1")
  await button(panel.locator(".rs-source"), "Add response").click()
  const modal = page.getByRole("dialog", { name: "Add response", exact: true })
  await expect(modal.locator(".rs-ordered")).toContainText("Platform announcement 1")
  await button(modal, "Add").click()
  await button(panel, "Save").click()
  await expect(panel.locator(".rs-project")).toContainText("#3")
  await button(panel, "Close").click()
  await expect(grid.locator("header")).toContainText("Revision 3")
  await expect(pick).toBeChecked()
  await button(grid.locator("header"), "Close").click()
  await button(page, "Edit scene").click()
  const writer = page.getByRole("dialog", { name: "Edit scene", exact: true })
  const input = writer.locator("#scene-write-" + first)
  await input.fill("Take the evening train.")
  await button(writer, "Use in reactive dialogue").click()
  const confirm = page.getByRole("dialog", { name: "Unsaved changes", exact: true })
  await expect(confirm).toContainText("Use in reactive dialogue")
  await button(confirm, "Save changes").click()
  await expect(panel.locator(".rs-source")).toContainText("Take the evening train.")
  await expect(panel.locator(".rs-project")).toContainText("#4")
  await button(panel, "Close").click()
  await expect(input).toHaveValue("Take the evening train.")
})
