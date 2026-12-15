import { expect } from "@playwright/test"
import { exampleId } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({ trace: "off", video: "off", screenshot: "off" })

test("reviewers see the earlier scene and prompt in a conditional choice", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  const origin = new URL(page.url()).origin
  async function request(action: string, payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const project = await request("get", { id: exampleId })
  const [first, second] = project.scenes[0].choices
  second.prior = { mode: "all", tests: [{ choice: first.id, taken: false }] }
  await request("save", { project })
  const reviewer = await browser.newPage()
  try {
    await signIn(reviewer, "reviewer")
    const rule = reviewer.locator('[id="review-choice-' + second.id + '"] small').first()
    await expect(rule).toContainText(project.scenes[0].title + " · " + first.label)
    await expect(rule).not.toContainText(first.id)
  } finally {
    await reviewer.close()
  }
})

test("a named reviewer comments on a scene and an editor replies and resolves the thread", async ({
  signIn,
  browser,
  page: editor,
}) => {
  await signIn(editor, "editor")
  await expect(editor.locator(".scene-title")).toHaveText("The Night Watch")
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const capture = async (name: string) => {
    await reviewer.mouse.move(1, 1)
    await expect(reviewer.getByRole("tooltip")).toHaveCount(0)
    await reviewer.screenshot({ path: "target/" + name + ".png", animations: "disabled" })
  }
  try {
    await signIn(reviewer, "reviewer")
    await expect(reviewer.locator('.reviewer-outline [aria-current="true"]')).toContainText("The Night Watch")
    await expect(reviewer.locator(".reviewer-heading h1")).toHaveText(
      "INT. LIGHTHOUSE – LANTERN ROOM – NIGHT",
    )
    await expect(reviewer.locator(".reviewer-role")).toHaveText("Reviewer")
    const manuscript = reviewer.locator(".reviewer-page")
    await expect(manuscript.locator("[data-review-text]").first()).toContainText("Fog swallows")
    await expect(manuscript.locator('textarea,input,[contenteditable="true"]')).toHaveCount(0)
    await expect(reviewer.locator(".workbench-bar")).toHaveCount(0)

    // Verify the same browser session is also denied a valid save over HTTP.
    const origin = new URL(reviewer.url()).origin
    const request = (action: string, payload: object) =>
      reviewer.request.post(origin + "/api/call", {
        headers: { Origin: origin },
        data: { action, payload, username: users.reviewer.username },
      })
    const current = await request("get", { id: exampleId })
    expect(current.status()).toBe(200)
    const project = await current.json()
    const save = await request("save", { project: { ...project, title: "Changed by reviewer" } })
    expect(save.status()).toBe(403)

    const reading = reviewer.locator(".reviewer .review-panel")
    await button(reading, "Comment on scene").click()
    const draft = reviewer.getByRole("dialog")
    await expect(draft.locator(".note-actor")).toContainText("@sam")
    await draft
      .getByLabel("Comment", { exact: true })
      .fill(
        "Check continuity on the radio. Should the static start before Mara recognizes Eli’s voice, or only after she says his name?",
      )
    await button(draft, "Add comment").click()
    await expect(reading.locator(".note-message")).toContainText("Check continuity")
    await expect(button(reading, "Resolve")).toHaveCount(0)
    await capture("reader")

    await button(editor, "Comments").click()
    const editing = editor.locator(".review-panel")
    await button(editing, "Refresh comments").click()
    const card = editing.locator(".note-card").filter({ hasText: "Check continuity" })
    await expect(card).toContainText("The Night Watch")
    await expect(card.locator(".note-by strong")).toHaveText("Sam Lee")
    await expect(card.locator(".note-by small")).toHaveText("@sam")
    await card.click()
    await editing
      .getByRole("textbox", { name: "Reply", exact: true })
      .fill(
        "Only after she says his name. Keep the first call clear so we hear exactly what Mara recognizes.",
      )
    await button(editing, "Reply").click()
    await expect(editing.locator(".note-message")).toHaveCount(2)
    await button(editing, "Resolve").click()
    await expect(editing.locator(".note-event")).toContainText("Resolved")

    await button(reviewer, "Refresh script").click()
    const reply = reading.locator(".note-message").filter({ hasText: "Only after she says his name." })
    await expect(reply.locator(".note-by strong")).toHaveText("Alex Martin")
    await expect(reply.locator(".note-by small")).toHaveText("@alex")
    await expect(reading.locator(".note-event")).toContainText("@alex · Resolved")
    await expect(button(reading, "Reopen")).toHaveCount(0)
    await capture("reader-resolved")
    await button(reading, "Back").click()
    await expect(reading.locator(".note-card")).toHaveCount(0)
    await reading.getByRole("tab", { name: "Resolved", exact: true }).click()
    await expect(reading.locator(".note-card")).toContainText("Check continuity")
    await expect(reviewer.locator(".reviewer-project")).toContainText(project.title)
    await expect(reviewer.locator(".reviewer-version")).toHaveText("Revision " + project.revision)
  } finally {
    await reviewer.close()
  }
})

test("a stale comment preserves its draft until the reviewer confirms the revised passage", async ({
  page: editor,
  browser,
  signIn,
}) => {
  await signIn(editor, "editor")
  const line = editor.locator(".manuscript .paragraph textarea").first()
  await expect(line).toHaveValue(/Fog swallows/)
  const reader = await browser.newPage({ viewport: { width: 1370, height: 840 } })
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Comment on line 1").click()
    const modal = reader.getByRole("dialog")
    const body = modal.getByLabel("Comment", { exact: true })
    const note = "Keep this close to Mara's point of view."
    await body.fill(note)
    await line.fill("A gull beats its wings against the window.")
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    const send = button(modal, "Add comment")
    const refresh = button(modal, "Refresh script")
    if (!(await refresh.isVisible())) await send.click()
    await expect(refresh).toBeEnabled()
    await refresh.click()
    await expect(body).toHaveValue(note)
    await expect(modal).toContainText("Fog swallows")
    await expect(modal).toContainText("A gull beats")
    await expect(send).toBeDisabled()
    await button(modal, "Reattach").click()
    await expect(modal).not.toContainText("Fog swallows")
    await expect(body).toHaveValue(note)
    await send.click()
    const panel = reader.locator(".review-panel")
    await expect(panel.locator(".note-message")).toHaveCount(1)
    await expect(panel).toContainText(note)
    await expect(panel.locator(".note-excerpt")).toContainText("A gull beats")
    await expect(panel).toContainText("Revision 2")
    await reader.setViewportSize({ width: 390, height: 780 })
    await reader.locator("button.reviewer-discuss").click()
    const reply = panel.getByRole("textbox", { name: "Reply", exact: true })
    await reply.fill("Look at the crest of the next wave.")
    await line.fill("A wave breaks against the glass.")
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    await button(panel, "Refresh comments").click()
    await button(reader, "Load latest").click()
    await expect(reply).toHaveValue("Look at the crest of the next wave.")
    await expect(panel).toContainText("A wave breaks")
    expect(await reader.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
  } finally {
    await reader.close()
  }
})
test("re-authentication covers the script and preserves an unsent draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const manuscript = page.locator(".manuscript")
  await button(manuscript, "Comment on line 1").click()
  const draft = page.getByRole("dialog", { name: "Add comment" })
  const body = draft.getByLabel("Comment", { exact: true })
  const message = "Can we see the clock while the light revolves?"
  await body.fill(message)
  await page.context().clearCookies()
  await button(draft, "Add comment").click()
  await expect(page.getByRole("dialog", { name: "Plotema" })).toBeVisible()
  await expect(manuscript).toBeHidden()
  await expect(draft).toBeHidden()
  await signIn(page, "editor", true)
  await expect(body).toHaveValue(message)
  await button(draft, "Add comment").click()
  await expect(page.locator(".note-message")).toHaveCount(1)
  await expect(page.locator(".note-message")).toContainText(message)
})
