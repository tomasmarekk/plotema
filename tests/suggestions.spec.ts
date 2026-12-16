import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { exampleId } from "../src/example"
import type { Project } from "../src/model"
import type { ReviewList } from "../src/reviewModel"
import { button, test, users } from "./accountServer"

test.use({ trace: "off", video: "off", screenshot: "off" })

async function request(page: Page, actor: "editor" | "reviewer", action: string, payload: object) {
  const origin = new URL(page.url()).origin
  return page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
}
async function read<T>(page: Page, action = "get", payload: object = { id: exampleId }): Promise<T> {
  const response = await request(page, "editor", action, payload)
  expect(response.status(), action).toBe(200)
  return response.json()
}
const panel = (page: Page) => page.locator(".review-panel")
const script = (page: Page) => page.locator(".manuscript .paragraph textarea").nth(2)
const modal = (page: Page) => page.getByRole("dialog")

test("a reviewer proposes one styled occurrence, an editor checks production impact and undoes the accepted edit", async ({
  page: editor,
  browser,
  signIn,
}) => {
  await signIn(editor, "editor")
  await expect(script(editor)).toHaveValue(/Meridian/)
  const project = await read<Project>(editor)
  const text = "Wait 🌙 here. Wait here."
  const start = text.lastIndexOf("here")
  const line = project.scenes[0].blocks[2]
  line.text = text
  line.emphasis = [{ start, end: start + 4, italic: true }]
  line.meta = {
    ...line.meta,
    status: "final",
    voice: "recorded",
    translations: { fr: { text: "Attends ici.", status: "final" } },
  }
  const saved = await read<Project>(editor, "save", { project })
  await editor.reload()
  await expect(script(editor)).toHaveValue(text)
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  try {
    await signIn(reviewer, "reviewer")
    const selection = reviewer.locator('[data-review-text="' + line.id + '"]')
    await expect(selection).toHaveText(text)
    await selection.locator("span").evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      document.getSelection()!.removeAllRanges()
      document.getSelection()!.addRange(range)
    })
    await expect(reviewer.locator(".reviewer-margin.has-selection")).toBeVisible()
    await button(reviewer, "Comment on line 3").click()
    const draft = modal(reviewer)
    await expect(draft.locator(".note-excerpt p")).toHaveText("Eli Ward · here")
    await button(draft, "Suggest an edit").click()
    const send = button(draft, "Send suggestion")
    await expect(send).toBeDisabled()
    const change = draft.getByLabel("Proposed wording", { exact: true })
    await expect(change).toHaveValue("here")
    await change.fill("outside")
    const result = "Wait 🌙 here. Wait outside."
    await expect(draft.locator(".sg-diff ins")).toHaveText("outside")
    await expect(draft.locator(".sg-diff section").last().locator("p")).toHaveText(result)
    await draft
      .getByLabel("Comment (optional)", { exact: true })
      .fill("Make the second instruction specific.")
    await send.click()
    const reader = panel(reviewer)
    await expect(reader.locator(".sg-pending")).toBeVisible()
    await expect(button(reader, "Review edit")).toHaveCount(0)
    await expect(button(reader, "Decline")).toHaveCount(0)
    await expect(reader.locator(".rev-approvals")).toHaveCount(0)
    const thread = (await read<ReviewList>(editor, "reviewList")).threads![0]
    expect(thread.anchor).toMatchObject({ start, end: start + 4, revision: saved.revision })
    expect(thread.suggestion).toEqual({ status: "pending", text: "outside" })
    expect(
      (
        await request(reviewer, "reviewer", "reviewUpdate", {
          id: saved.id,
          action: "accept",
          threadId: thread.id,
          version: thread.version,
          revision: saved.revision,
          requestId: randomUUID(),
        })
      ).status(),
    ).toBe(403)
    expect(await read(editor)).toEqual(saved)

    await editor.bringToFront()
    await button(editor, "Comments").click()
    const notes = panel(editor)
    await button(notes, "Refresh comments").click()
    await button(notes, "Filter").click()
    await editor.getByRole("menuitem", { name: "Suggestions", exact: true }).click()
    await notes.getByLabel("Search comments or authors").fill("outside")
    await expect(notes.locator(".note-card")).toHaveCount(1)
    await notes.locator(".note-card").click()
    await expect(notes.locator(".sg-diff ins span")).toHaveCSS("font-style", "italic")
    await button(notes, "Review edit").click()
    const confirm = modal(editor)
    const impact = confirm.locator(".rev-approvals")
    await expect(impact).toContainText("Final → In review")
    await expect(impact).toContainText("Recorded → Pickup")
    await expect(impact).toContainText("fr → In review")
    await button(confirm, "Accept edit").click()
    await expect(notes.locator(".sg-accepted")).toContainText("Revision " + (saved.revision + 1))
    await expect(notes.locator(".note-warn")).toHaveCount(0)
    await expect(script(editor)).toHaveValue(result)
    const accepted = await read<Project>(editor)
    expect(accepted.scenes[0].blocks[2]).toMatchObject({
      text: result,
      emphasis: [{ start, end: start + 7, italic: true }],
      meta: { voice: "pickup", status: "review", translations: { fr: { status: "review" } } },
    })
    await reviewer.bringToFront()
    await button(reviewer, "Refresh script").click()
    await expect(selection.locator("mark")).toHaveText("outside")
    await expect(reader.locator(".note-event")).toContainText("@alex · Accepted")
    await expect(reader.locator(".note-message")).toContainText("Make the second instruction specific.")
    await editor.bringToFront()
    await button(editor, "Undo").click()
    await expect(script(editor)).toHaveValue(text)
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    await expect(notes.locator(".sg-accepted")).toBeVisible()
    await expect(notes.locator(".note-warn")).toBeVisible()
    expect((await read<Project>(editor)).scenes[0].blocks[2]).toEqual(saved.scenes[0].blocks[2])
    expect((await read<ReviewList>(editor, "reviewList")).threads![0].suggestion).toEqual({
      text: "outside",
      status: "accepted",
      revision: accepted.revision,
    })
  } finally {
    await reviewer.close()
  }
})

test("a choice can be proposed without a comment and a partial deletion remains a separate decision", async ({
  page: editor,
  browser,
  signIn,
}) => {
  await signIn(editor, "editor")
  const line = script(editor)
  await expect(line).toHaveValue(/Meridian/)
  const original = await read<Project>(editor)
  const reviewer = await browser.newPage({ viewport: { width: 1380, height: 850 } })
  try {
    await signIn(reviewer, "reviewer")
    await button(reviewer, "Comment on choice 1").click()
    const draft = modal(reviewer)
    await button(draft, "Suggest an edit").click()
    const change = draft.getByLabel("Proposed wording", { exact: true })
    await change.fill("")
    await expect(button(draft, "Send suggestion")).toBeDisabled()
    await change.fill("Pick up the receiver")
    await button(draft, "Send suggestion").click()
    await expect(panel(reviewer).locator(".sg-pending")).toBeVisible()
  } finally {
    await reviewer.close()
  }
  await editor.bringToFront()
  await line.focus()
  await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, el.value.indexOf("this")))
  await line.press("Control+Alt+m")
  const draft = modal(editor)
  await button(draft, "Suggest an edit").click()
  await button(draft, "Delete selected words").click()
  await expect(draft.locator(".sg-diff del")).toHaveText("North Point,")
  await button(draft, "Send suggestion").click()
  const notes = panel(editor)
  await button(notes, "Review edit").click()
  await button(draft, "Accept edit").click()
  await expect(line).toHaveValue(/^this is the Meridian/)
  await button(notes, "Next suggestion").click()
  await expect(notes.locator(".sg-diff section").last()).toContainText("Pick up the receiver")
  await button(notes, "Review edit").click()
  await button(draft, "Accept edit").click()
  await expect(notes.locator(".sg-accepted")).toBeVisible()
  const latest = await read<Project>(editor)
  expect(latest.revision).toBe(original.revision + 2)
  expect(latest.scenes[0].choices[0]).toEqual({
    ...original.scenes[0].choices[0],
    label: "Pick up the receiver",
  })
  await expect(button(notes, "Reopen")).toHaveCount(0)
})

async function propose(page: Page, project: Project, word: string, suggestion: string, body = "") {
  const scene = project.scenes[0]
  const block = scene.blocks[2]
  const start = block.text.indexOf(word)
  expect(start).toBeGreaterThanOrEqual(0)
  return read<{ threadId: number }>(page, "reviewCreate", {
    id: project.id,
    requestId: randomUUID(),
    priority: "normal",
    body,
    suggestion,
    anchor: {
      sceneId: scene.id,
      kind: "block",
      targetId: block.id,
      revision: project.revision,
      start,
      end: start + word.length,
    },
  })
}

test("suggestion selection compares alternatives, saves one revision and undoes all wording together", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await expect(script(page)).toHaveValue(/Meridian/)
  const p = await read<Project>(page)
  const text = p.scenes[0].blocks[2].text
  const next = text
    .replace("the Meridian", "Meridian calling")
    .replace("lost the coast", "lost sight of shore")
  await propose(page, p, "the Meridian", "Meridian calling", "Keep the call short")
  await propose(page, p, "lost the coast", "lost sight of shore", "Keep the coast in the line")
  await propose(page, p, "lost", "passed", "Keep a different reading")
  await propose(page, p, "see us", "hear us", "Sound only")
  await button(page, "Comments").click()
  const inbox = panel(page)
  await button(inbox, "Refresh comments").click()
  await inbox.getByLabel("Search comments or authors").fill("Keep")
  await expect(inbox.locator(".note-card")).toHaveCount(3)
  await button(inbox, "Review suggestions").click()
  const desk = modal(page)
  const check = (index: number) =>
    desk.locator(".sgb-proposal").nth(index).locator(".checkbox__control").click()
  const preview = button(desk, "Preview selection")
  await expect(desk.locator(".sgb-proposal")).toHaveCount(3)
  await expect(preview).toBeDisabled()
  const query = desk.getByLabel("Search comments or authors")
  await query.fill("different reading")
  await expect(desk.locator(".sgb-proposal")).toHaveCount(1)
  await expect(desk.getByRole("button", { name: /^Select non-overlapping edits/ })).toBeDisabled()
  await query.fill("")
  await desk.getByRole("button", { name: /^Select non-overlapping edits/ }).click()
  await expect(desk.locator('.sgb-proposal[data-selected="true"]')).toHaveCount(1)
  await query.fill("Keep the coast")
  await expect(desk.getByRole("status")).toContainText("Selected outside results")
  await query.fill("")
  await check(1)
  await check(2)
  await expect(preview).toBeDisabled()
  await expect(desk.locator(".sgb-notice")).toContainText("overlap")
  await check(2)
  await expect(desk.locator(".sg-diff ins")).toHaveText(["Meridian calling", "lost sight of shore"])
  await preview.click()
  await expect(desk.locator(".sgb-report")).toHaveCount(1)
  await expect(desk.locator(".sgb-report .sg-diff p").last()).toHaveText(next)
  await expect(desk.locator(".rev-approvals")).toContainText("Recorded → Pickup")
  expect(await read(page)).toEqual(p)
  await button(desk, "Back").click()
  await expect(desk.locator('.sgb-proposal[data-selected="true"]')).toHaveCount(2)
  await preview.click()
  await button(desk, "Accept selection").click()
  await expect(desk).toHaveCount(0)
  await expect(script(page)).toHaveValue(next)
  const stored = await read<Project>(page)
  expect(stored.revision).toBe(p.revision + 1)
  const threads = (await read<ReviewList>(page, "reviewList")).threads!
  const accepted = threads.filter((t) => t.resolved)
  expect(accepted).toHaveLength(2)
  for (const thread of accepted) {
    expect(thread.suggestion).toMatchObject({ status: "accepted", revision: stored.revision })
    expect(thread.events.at(-1)).toMatchObject({ action: "accept", authorId: users.editor.username })
  }
  expect(threads.filter((t) => !t.resolved)).toHaveLength(2)
  await inbox.getByRole("tab", { name: "Resolved", exact: true }).click()
  await inbox.locator(".note-card").filter({ hasText: "Keep the coast" }).click()
  await expect(inbox.locator(".sg-context .note-excerpt p")).toHaveText(next)
  await expect(inbox.locator(".note-warn")).toHaveCount(0)
  await button(inbox, "Show in script").click()
  expect(
    await script(page).evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd),
    ),
  ).toBe("lost sight of shore")
  await button(page, "Undo").click()
  await expect(script(page)).toHaveValue(text)
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect((await read<Project>(page)).scenes[0].blocks[2]).toEqual(p.scenes[0].blocks[2])
  expect((await read<ReviewList>(page, "reviewList")).threads).toEqual(threads)
})

test("a reply after the suggestion selection preview blocks all decisions", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await expect(script(page)).toHaveValue(/Meridian/)
  const p = await read<Project>(page)
  await propose(page, p, "lost", "passed")
  const { threadId } = await propose(page, p, "see us", "hear us")
  await button(page, "Comments").click()
  await button(panel(page), "Refresh comments").click()
  await button(panel(page), "Review suggestions").click()
  const desk = modal(page)
  await desk.getByRole("button", { name: /^Select non-overlapping edits/ }).click()
  await button(desk, "Preview selection").click()
  await expect(desk.locator(".sgb-report")).toHaveCount(1)
  await read(page, "reviewReply", { id: p.id, threadId, requestId: randomUUID(), body: "One moment" })
  const apply = button(desk, "Accept selection")
  if (await apply.isEnabled()) await apply.click()
  await expect(desk.locator(".sgb-notice")).toContainText("no longer matches")
  await expect(apply).toBeDisabled()
  expect(await read(page)).toEqual(p)
  expect((await read<ReviewList>(page, "reviewList")).threads!.every((t) => !t.resolved)).toBe(true)
})
