import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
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
const ask = "Who left the key?"
const why = "Why did he leave it?"
const answer = "To make sure I came back."
function story() {
  const p = makeProject("Night train", "Lost property")
  p.characters = [{ id: "pilot", name: "Mara Vale", description: "", color: "#87aa99" }]
  p.scenes[0].blocks[0].text = "Waiting."
  p.outline = [{ type: "scene", id: p.scenes[0].id }]
  return p
}
async function open(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Conversations").click()
  const modal = page.getByRole("dialog", { name: "Conversations", exact: true })
  const desk = modal.locator(".ch")
  await expect(desk).toBeVisible()
  return { modal, desk, header: modal.locator("header").first() }
}

test("write and rehearse a gated conversation after expansion, recover a lost receipt and compact in place", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const book = await request(page, "save", { project: story() })
  const notes = growCastProject(book)
  const { id, title } = book
  await request(page, "expandScript", { id, revision: 1, project: book })
  const calls: string[] = []
  const attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    calls.push(action)
    if (action === "saveScriptCards") {
      attempts.push(payload.requestId)
      if (attempts.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { desk, header } = await open(page, title)
  await button(desk, "New topics").click()
  const form = page.getByRole("dialog").last()
  const cards = form.locator(".ch-card")
  const first = cards.first()
  await first.getByLabel("Question or prompt").fill(ask)
  await first.getByRole("combobox", { name: "Reply speaker" }).fill("Mara")
  await page.getByRole("option").filter({ hasText: "Mara Vale" }).click()
  await first.getByRole("textbox", { name: /^Reply\*?$/ }).fill("My brother.")
  await button(form, "Add another topic").click()
  const second = cards.nth(1)
  await second.getByLabel("Question or prompt").fill(why)
  await second.getByRole("textbox", { name: /^Reply\*?$/ }).fill(answer)
  await second.getByRole("combobox", { name: "Ask after" }).fill("key")
  await page.getByRole("option").filter({ hasText: ask }).click()
  await form.getByLabel("Ending scene title").fill("Departure")
  await button(form, "Create topics").click()
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await expect(header).toContainText("3")
  expect(attempts).toHaveLength(2)
  expect(attempts[1]).toBeTruthy()
  expect(attempts[1]).toBe(attempts[0])
  await expect(button(header, "Undo")).toBeEnabled()
  await button(desk, "Rehearse").focus()
  await page.keyboard.press("Control+z")
  await expect(header).toContainText("4")
  await expect(desk.locator(".ch-item")).toHaveCount(0)
  await button(header, "Redo").click()
  await expect(header).toContainText("5")
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await expect(desk.locator(".ch-reply")).toContainText("My brother.")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/desk-" + browserName + ".png" })
  await button(desk, "Rehearse").click()
  const select = (name: string) =>
    desk.locator(".ch-answers button").filter({ has: page.locator("strong").filter({ hasText: name }) })
  await expect(select(why)).toBeDisabled()
  await select(ask).click()
  await select("Back to topics").click()
  await expect(select(ask)).toBeDisabled()
  await expect(select(why)).toBeEnabled()
  await button(desk, "Undo last choice").click()
  await select("Back to topics").click()
  await expect(select(why)).toBeEnabled()
  if (out) await page.screenshot({ path: out + "/rehearse-" + browserName + ".png" })
  await button(desk, "Open this path in Play").click()
  const play = page.locator(".script-playback")
  await expect(button(play.locator(".pp-action"), ask)).toHaveCount(0)
  await button(play.locator(".pp-action"), why).click()
  await expect(play.locator(".read-page")).toContainText(answer)
  await button(play.locator("header"), "Back").click()
  await expect(select(why)).toBeEnabled()
  await button(desk, "Topics").click()
  await button(desk, "Open reply in script").click()
  await expect(page.locator(".read-page")).toContainText("My brother.")
  expect(calls).toContain("scriptPlay")
  expect(calls.filter((action) => ["get", "save", "validate", "play"].includes(action))).toEqual([])
  await request(page, "saveScriptCards", { id, revision: 5, notes })
  const full = await request(page, "compactScript", { id, revision: 6 })
  expect(full.id).toBe(id)
  const [hub, a, b, end] = full.scenes
  expect(hub.choices.map((c) => c.target)).toEqual([a.id, b.id, end.id])
  expect(hub.choices[1].prior).toEqual({ mode: "all", tests: [{ choice: hub.choices[0].id, taken: true }] })
  expect(b.blocks[0]).toMatchObject({ kind: "dialogue", speaker: "pilot", text: answer })
  expect(a.choices[0].target).toBe(hub.id)
  expect(b.choices[0].target).toBe(hub.id)
  expect(full.outline?.[1]).toMatchObject({ type: "group", kind: "conversation", title: "Lost property" })
})

const line = "Leave it by the lighthouse. 港"
async function existing(page: Page) {
  const p = story()
  const hub = p.scenes[0]
  const reply = makeScene("Arrival")
  const end = makeScene("Departure")
  reply.blocks = [
    makeBlock("action", "The platform is deserted. ".repeat(24)),
    makeBlock("dialogue", line, "pilot"),
  ]
  hub.choices = [makeChoice(reply.id, ask), makeChoice(reply.id, why), makeChoice(end.id, "Board")]
  reply.choices = [makeChoice(hub.id, "Ask another")]
  p.scenes.push(reply, end)
  p.outline = p.scenes.map((s) => ({ type: "scene", id: s.id }))
  const { id } = await request(page, "createPagedScript", { project: p })
  return { id, hub, reply, end, ...(await open(page, p.title)) }
}

test("search beyond the excerpt, apply repeatability to matches, add a return and edit the stored choice", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { id, desk, header } = await existing(page)
  await expect(desk.locator(".ch-reply")).toContainText(line)
  await expect(desk.locator(".ch-inspector")).toContainText("This reply is shared")
  const search = desk.getByRole("textbox", { name: "Find a topic, speaker or reply" })
  // Do not let a local excerpt stand in for all matches while the request is pending.
  let resume!: () => void
  const paused = new Promise<void>((ready) => {
    resume = ready
  })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action === "scriptStructureSearch") await paused
    await route.continue()
  })
  await search.fill("lighthouse")
  try {
    await expect(desk.locator(".ch-bulk")).toHaveAttribute("inert", "")
  } finally {
    resume()
  }
  await expect(desk.locator(".ch-item")).toHaveCount(2)
  await desk.getByRole("checkbox", { name: "All responses" }).press("Space")
  await button(desk.locator(".ch-bulk"), "Once").click()
  await expect(header).toContainText("Revision 2")
  await search.fill("")
  await button(desk, "Leaves").click()
  await button(desk, "Add a return choice").click()
  const form = page.getByRole("dialog").last()
  await form.getByLabel("Return wording").fill("Wait for the next train")
  await button(form, "Add a return choice").click()
  await expect(header).toContainText("Revision 3")
  await expect(desk.locator(".ch-warning")).toContainText("No unconditional way out")
  await button(desk, "Returns").click()
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await button(desk, "Move down").click()
  await expect(header).toContainText("Revision 4")
  await button(desk, "Edit choice").click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await expect(edit.getByLabel("Choice text")).toHaveValue(ask)
  await edit.getByLabel("Choice text").fill("Whose key?")
  await button(edit, "Save").click()
  await expect(header).toContainText("Revision 5")
  await expect(desk.locator(".ch-item").nth(1)).toContainText("Whose key?")
  await button(desk, "Explore from this reply").click()
  await expect(desk.locator(".ch-item")).toHaveCount(1)
  await button(desk, "New topics").click()
  await expect(form.getByRole("combobox", { name: "Reply speaker" })).toHaveValue("Mara Vale")
  await button(form, "Cancel").click()
  const full = await request(page, "compactScript", { id, revision: 5 })
  const [hub, reply, end] = full.scenes
  expect(hub.choices.map((c) => c.label)).toEqual([why, "Whose key?", "Board"])
  expect(hub.choices.map((c) => !!c.once)).toEqual([true, true, false])
  expect(reply.blocks[1].text).toBe(line)
  expect(end.choices[0]).toMatchObject({ label: "Wait for the next train", target: hub.id })
})

test("preserve a competing save and offer only the rejected menu for recovery", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const { id, hub, desk, modal, header } = await existing(page)
  await expect(desk.locator(".ch-reply")).toContainText(line)
  await request(page, "saveScriptCards", {
    id,
    revision: 1,
    notes: [{ id: hub.id, before: hub.notes, after: "Editorial note" }],
  })
  await button(desk, "Move down").click()
  await expect(modal).toContainText("The project changed.")
  await expect(button(header, "Undo")).toBeDisabled()
  await button(modal, "Copy changes").click()
  const copy = page.getByRole("dialog", { name: "Copy changes" })
  const changes = JSON.parse(await copy.locator("textarea").inputValue())
  expect(changes.project).toBeUndefined()
  expect(changes.conversation.menu[0].keep.id).toBe(hub.choices[1].id)
  const { version } = await request<{ version: number }>(page, "projectAccess", { id })
  await request(page, "updateProjectAccess", {
    id,
    version,
    owner: users.editor.username,
    members: [{ username: users.successor.username, access: "reviewer" }],
  })
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    const { origin } = new URL(peer.url())
    for (const [action, fields] of [
      ["scriptCards", { offset: 0, conversation: true }],
      ["scriptStructureSearch", { conversation: true, query: "key", on: "On", off: "Off" }],
      ["saveScriptCards", { conversation: changes.conversation }],
    ] as const) {
      const result = await peer.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: { username: users.successor.username, action, payload: { id, revision: 2, ...fields } },
      })
      expect([403, 404]).toContain(result.status())
      expect(await result.text()).not.toContain(ask)
    }
  } finally {
    await peer.close()
  }
  const full = await request(page, "compactScript", { id, revision: 2 })
  expect(full.scenes[0].notes).toBe("Editorial note")
  expect(full.scenes[0].choices.map((c) => c.id)).toEqual(hub.choices.map((c) => c.id))
})
