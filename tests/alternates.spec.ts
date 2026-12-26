import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import type { Alternate, AlternatePage } from "../src/alternateModel"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})

type Actor = keyof typeof users
function request(page: Page, action: string, payload: object, actor: Actor = "editor") {
  const { origin } = new URL(page.url())
  return page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
}
async function call<T = Project>(page: Page, action: string, payload: object, actor?: Actor): Promise<T> {
  const response = await request(page, action, payload, actor)
  expect(response.status(), action).toBe(200)
  return response.json()
}

const editor = (page: Page) => page.getByRole("dialog", { name: "Line alternates", exact: true })
const wording = (page: Page) => editor(page).getByRole("textbox", { name: "Alternate wording" })
const note = (page: Page) => editor(page).getByRole("textbox", { name: "Writer’s note" })
const option = (page: Page, text: string) =>
  editor(page).locator(".alt-options article").filter({ hasText: text })
const main = (page: Page) =>
  page.locator(".manuscript").getByRole("textbox", { name: "Dialogue 3", exact: true })
const get = (page: Page, p: Project) => call(page, "get", { id: p.id })
const proposals = async (page: Page, p: Project, actor?: Actor) =>
  (await call<AlternatePage>(page, "alternatePage", { id: p.id }, actor)).items

async function enter(page: Page, project = example()) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(main(page)).toHaveValue(saved.scenes[0].blocks[2].text)
  return saved
}
async function open(page: Page) {
  await main(page).press("Control+Shift+L")
  await expect(editor(page)).toBeVisible()
}
async function save(page: Page, text: string) {
  await button(editor(page), "New alternate").click()
  await wording(page).fill(text)
  await button(editor(page), "Save alternate").click()
  await expect(option(page, text)).toBeVisible()
}

test("writing, previewing, preferring and revising a private line leaves the manuscript and export intact", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const original = p.scenes[0].blocks[2]
  const first = "Keep your light on."
  const second = "Keep your light on until dawn."
  const memo = "Shorter delivery for the booth."
  await open(page)
  const dialog = editor(page)
  await button(dialog, "New alternate").click()
  await expect(wording(page)).toHaveValue(original.text)
  await expect(dialog.getByRole("checkbox", { name: "Share with project editors" })).not.toBeChecked()
  await wording(page).fill(first)
  await note(page).fill(memo)
  await button(dialog, "Preview in scene").click()
  await expect(dialog.locator(".alt-page .focus p")).toHaveText(first)
  await expect(dialog.locator(".alt-page")).toContainText(p.scenes[0].blocks[3].text)
  await button(dialog, "Compare wording").click()
  await expect(dialog.locator(".alt-source")).toContainText(original.text)
  await wording(page).press("Control+Enter")
  const row = option(page, first)
  await button(row, "Mark as preferred").click()
  await expect(button(row, "Remove preference")).toBeVisible()
  await button(row, "Edit alternate").click()
  await expect(note(page)).toHaveValue(memo)
  await wording(page).fill("Abandoned version")
  await button(dialog, "Cancel").click()
  await button(page, "Keep writing").click()
  await expect(wording(page)).toHaveValue("Abandoned version")
  await button(dialog, "Cancel").click()
  await button(page.getByRole("dialog", { name: "Discard your unsaved alternate?" }), "Confirm").click()
  await button(row, "Edit alternate").click()
  await expect(wording(page)).toHaveValue(first)
  await wording(page).fill(second)
  await button(dialog, "Save alternate").click()
  await expect(option(page, second)).toBeVisible()
  await button(dialog, "Close").click()
  await expect(main(page)).toHaveValue(original.text)
  expect(await get(page, p)).toEqual(p)
  const saved = await proposals(page, p)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    lineId: original.id,
    text: second,
    note: memo,
    preferred: true,
    shared: false,
    version: 2,
  })
  await button(page, "Export").click()
  const download = page.waitForEvent("download")
  await button(page.getByRole("dialog", { name: "Export" }), "Export").click()
  const data = await readFile(await (await download).path(), "utf8")
  expect(JSON.parse(data)).toEqual(p)
  expect(data).not.toContain(memo)
  expect(data).not.toContain(second)
})

test("pasting a long reading in a narrow scene preview keeps the writing area in view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await open(page)
  await page.setViewportSize({ width: 360, height: 630 })
  await button(editor(page), "Preview in scene").click()
  await button(editor(page), "New alternate").click()
  const input = wording(page)
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport({ ratio: 0.99 })
  const reading = "North Point, can you hear us? ".repeat(100).trimEnd()
  await input.fill(reading)
  await expect(editor(page).locator(".alt-page .focus p")).toHaveText(reading)
  await expect(input).toBeInViewport({ ratio: 0.99 })
  await expect(input).toBeFocused()
  expect(await get(page, p)).toEqual(p)
})

test("one review applies a recorded line and a translated choice, then undo restores both", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = example()
  const first = project.scenes[0]
  first.blocks[2].meta!.translations = { fr: { text: "Original call", status: "final" } }
  first.choices[0].translations = { fr: { text: "Original answer", status: "final" } }
  const p = await enter(page, project)
  const original = p.scenes[0]
  const spoken = "The coast has disappeared. Are you there?"
  const label = "Call the ship back"
  await open(page)
  await save(page, spoken)
  const dialog = editor(page)
  await button(option(page, spoken), "Choose for review").click()
  await button(dialog, "Add a line").click()
  const picker = page.getByRole("dialog", { name: "Add a line" })
  await picker.getByRole("textbox").fill(original.choices[0].id)
  await picker.locator(".alt-line").filter({ hasText: original.choices[0].label }).click()
  await expect(dialog.locator(".alt-line[aria-pressed=true]")).toContainText(original.choices[0].label)
  await save(page, label)
  await button(option(page, label), "Choose for review").click()
  await button(dialog, "Review changes · 2").click()
  const review = dialog.locator(".alt-review article")
  await expect(review).toHaveCount(2)
  await expect(review.first()).toContainText("Recorded → Pickup")
  await expect(review.last()).toContainText("fr → In review")
  expect(await get(page, p)).toEqual(p)
  await button(dialog, "Apply to script · 2").click()
  await expect(main(page)).toHaveValue(spoken)
  await expect(button(page, "Edit choice · " + label)).toBeVisible()
  const applied = await get(page, p)
  expect(applied.revision).toBe(p.revision + 1)
  expect(applied.scenes[0].blocks[2]).toEqual({
    ...original.blocks[2],
    text: spoken,
    meta: {
      ...original.blocks[2].meta,
      status: "review",
      voice: "pickup",
      translations: { fr: { text: "Original call", status: "review" } },
    },
  })
  expect(applied.scenes[0].choices[0]).toEqual({
    ...original.choices[0],
    label,
    translations: { fr: { text: "Original answer", status: "review" } },
  })
  const kept = await proposals(page, p)
  for (const text of [original.blocks[2].text, original.choices[0].label])
    expect(kept.find((a) => a.text === text)).toMatchObject({ owned: true, shared: false })
  await button(page, "Undo").click()
  await expect(main(page)).toHaveValue(original.blocks[2].text)
  await expect(button(page, "Edit choice · " + original.choices[0].label)).toBeVisible()
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get(page, p)).scenes).toEqual(p.scenes)
})

test("a conflicting edit leaves the local text and notes available while preserving the other revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const base = { id: p.id, revision: p.revision, lineId: p.scenes[0].blocks[2].id, shared: true }
  const first = await call<Alternate>(page, "alternateSave", {
    ...base,
    text: "Original pitch",
    note: "First note",
  })
  await open(page)
  await button(option(page, first.text), "Edit alternate").click()
  await wording(page).fill("My rewrite")
  await note(page).fill("New direction")
  const other = await call<Alternate>(page, "alternateSave", {
    ...base,
    altId: first.altId,
    version: first.version,
    text: "Other rewrite",
    note: "Another note",
  })
  await button(editor(page), "Save alternate").click()
  await expect(editor(page)).toContainText("The list of alternates has changed.")
  await expect(wording(page)).toHaveValue("My rewrite")
  await expect(note(page)).toHaveValue("New direction")
  expect(await proposals(page, p)).toEqual([other])
  await button(editor(page), "Refresh alternates").click()
  await expect(editor(page).getByRole("checkbox", { name: "Share with project editors" })).not.toBeChecked()
  await expect(wording(page)).toHaveValue("My rewrite")
  await button(editor(page), "Save alternate").click()
  await expect(option(page, "My rewrite")).toBeVisible()
  const copies = await proposals(page, p)
  expect(copies).toHaveLength(2)
  expect(copies).toContainEqual(other)
  expect(copies.find((a) => a.altId !== first.altId)).toMatchObject({
    text: "My rewrite",
    note: "New direction",
    shared: false,
  })
  expect(await get(page, p)).toEqual(p)
})

test("a collaborator sees only shared options, preferences stay personal and a reviewer cannot read drafts", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const ref = { id: p.id }
  const { owner, version } = await call<{ owner: string; version: number }>(page, "projectAccess", ref)
  await call(page, "updateProjectAccess", {
    ...ref,
    owner,
    version,
    members: [
      { username: users.successor.username, access: "editor" },
      { username: users.reviewer.username, access: "reviewer" },
    ],
  })
  const privateText = "Draft kept on my desk."
  const shared = "Leave the lantern burning."
  await open(page)
  await save(page, privateText)
  await button(editor(page), "New alternate").click()
  await wording(page).fill(shared)
  await note(page).fill("Timing for the workshop.")
  await editor(page).getByText("Share with project editors", { exact: true }).click()
  await expect(editor(page).getByRole("checkbox", { name: "Share with project editors" })).toBeChecked()
  await button(editor(page), "Save alternate").click()
  await expect(option(page, shared)).toBeVisible()
  const peer = await browser.newPage()
  const reviewer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await button(peer, p.title).click()
    await open(peer)
    const visible = option(peer, shared)
    await expect(visible).toBeVisible()
    await expect(option(peer, privateText)).toHaveCount(0)
    await expect(button(visible, "Edit alternate")).toHaveCount(0)
    await button(visible, "Mark as preferred").click()
    await expect(button(visible, "Remove preference")).toBeVisible()
    const theirs = await proposals(peer, p, "successor")
    expect(theirs).toHaveLength(1)
    expect(theirs[0]).toMatchObject({ text: shared, owned: false, shared: true, preferred: true })
    expect((await proposals(page, p)).find((a) => a.text === shared)?.preferred).toBe(false)
    await button(editor(peer), "Writer’s comparison sheet").click()
    const report = peer.getByRole("dialog", { name: "Writer’s comparison sheet" })
    await expect(report.getByRole("checkbox", { name: "Include writer’s notes" })).not.toBeChecked()
    const file = peer.waitForEvent("download")
    await button(report, "Export").click()
    const html = await readFile(await (await file).path(), "utf8")
    expect(html).toContain(shared)
    expect(html).not.toContain(privateText)
    expect(html).not.toContain("Timing for the workshop.")
    await signIn(reviewer, "reviewer")
    await button(reviewer, p.title).click()
    await expect(reviewer.locator(".reviewer-page")).toContainText("Fog swallows")
    for (const action of ["alternateIndex", "alternatePage"])
      expect((await request(reviewer, action, ref, "reviewer")).status()).toBe(403)
  } finally {
    await peer.close()
    await reviewer.close()
  }
})

for (const mode of ["Full", "Full copy", "Paged library", "Paged scene"]) {
  test("recover only the unsaved alternate fields after access is revoked · " + mode, async ({
    page, browser, signIn,
  }) => {
    const admin = await browser.newPage()
    try {
      await signIn(admin, "admin")
      await page.bringToFront()
      await signIn(page, "editor")
      const project = example()
      const scene = project.scenes[0]
      const lineId = scene.blocks[2].id
      const paged = mode.startsWith("Paged")
      const { id, revision } = await call(page, paged ? "createPagedScript" : "save", { project })
      const ref = { id, revision, lineId }
      const { altId, version } = await call<Alternate>(page, "alternateSave", {
        ...ref, text: "Earlier reading.", note: "Private direction.", shared: false,
        scope: paged ? { sceneId: scene.id, position: 0 } : undefined,
      })
      const before = await call<AlternatePage>(page, "alternatePage", { id })
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      if (!paged) await open(page)
      else if (mode === "Paged library") await button(page, "Line alternates").click()
      else {
        await button(page, "Edit scene").click()
        await page.locator("#scene-write-" + lineId).press("Control+Shift+L")
      }
      const memo = "  Hold the last beat.\n"
      const text = "Keep the signal alive."
      let changes: object
      if (mode === "Full") {
        await button(option(page, "Earlier reading."), "Edit alternate").click()
        await note(page).fill(memo)
        changes = { altId, version, note: memo }
      } else if (mode === "Full copy") {
        await button(option(page, "Earlier reading."), "More actions").click()
        await page.getByRole("menuitem", { name: "Copy to another line" }).click()
        const picker = page.getByRole("dialog", { name: "Add a line" })
        const target = scene.choices[0]
        await picker.getByRole("textbox").fill(target.id)
        await picker.locator(".alt-line").filter({ hasText: target.label }).click()
        await expect(note(page)).toHaveValue("Private direction.")
        await note(page).fill("")
        changes = { lineId: target.id, copiedFrom: { altId, version }, note: "" }
      } else {
        await button(editor(page), "New alternate").click()
        await expect(wording(page)).toHaveValue(scene.blocks[2].text)
        if (mode === "Paged library") {
          await wording(page).fill(text)
          await editor(page).getByRole("checkbox", { name: "Share with project editors" }).press("Space")
          changes = { text, shared: true }
        } else {
          await note(page).fill(memo)
          changes = { note: memo }
        }
      }
      const access = async (grant: boolean) => {
        const { version } = await call<{ version: number }>(admin, "projectAccess", { id }, "admin")
        await call(admin, "updateProjectAccess", {
          id, version, owner: users.admin.username,
          members: grant ? [{ username: users.editor.username, access: "editor" }] : [],
        }, "admin")
      }
      await access(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      await expect(editor(page)).toHaveCount(0, { timeout: 14000 })
      const recover = button(page, "Download draft")
      await expect(recover).toBeVisible()
      const file = page.waitForEvent("download")
      await recover.click()
      expect(JSON.parse(await readFile(await (await file).path(), "utf8"))).toEqual({ ...ref, ...changes })
      await access(true)
      expect(await call(page, "alternatePage", { id })).toEqual(before)
    } finally {
      await admin.close()
    }
  })
}

test("the companion pane targets its own paragraph and clears its badge after confirmed deletion", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await page.keyboard.press("Control+g")
  const go = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await go.fill("#2")
  await go.press("Control+Enter")
  const reference = page.getByRole("complementary", { name: "References" })
  const focused = reference.locator(".rsheet-line").first()
  const cue = p.scenes[1].blocks[0]
  await expect(focused.locator("textarea")).toHaveValue(cue.text)
  await focused.locator("textarea").press("Control+Shift+L")
  await expect(editor(page).locator(".alt-source")).toContainText(cue.text)
  const text = "What did I leave behind?"
  await save(page, text)
  await button(editor(page), "Close").click()
  await expect(focused.locator("[data-alt-count]")).toHaveAttribute("data-alt-count", "1")
  expect((await proposals(page, p))[0].lineId).toBe(cue.id)
  await expect(main(page)).toHaveValue(p.scenes[0].blocks[2].text)
  await focused.locator("textarea").press("Control+Shift+L")
  await button(option(page, text), "More actions").click()
  await page.getByRole("menuitem", { name: "Delete alternate" }).click()
  const confirm = page.getByRole("dialog", { name: "Delete alternate" })
  await expect(confirm).toContainText(text)
  await button(confirm, "Delete").click()
  await expect(editor(page).locator(".alt-empty")).toBeVisible()
  await button(editor(page), "Close").click()
  await expect(focused.locator("[data-alt-count]")).toHaveCount(0)
  expect(await proposals(page, p)).toEqual([])
  expect(await get(page, p)).toEqual(p)
})
