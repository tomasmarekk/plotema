import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import type { Summary } from "../src/cutModel"
import { randomUUID } from "node:crypto"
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

const shelf = (page: Page) => page.locator(".cuts-pane")
const tools = (page: Page) => page.locator(".script-pane .edit-tools")
const line = (page: Page, n: number) => page.locator(".manuscript .paragraph textarea").nth(n)
const modal = (page: Page) => page.getByRole("dialog")
const get = (page: Page, p: Project) => call(page, "get", { id: p.id })
const list = (page: Page, p: Project, archived = false) =>
  call<Summary[]>(page, "cutList", { id: p.id, archived })
async function enter(page: Page, project = example()) {
  const saved = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(line(page, 0)).toHaveValue(project.scenes[0].blocks[0].text)
  return saved
}
async function capture(page: Page, remove = false) {
  await line(page, 2).focus()
  await button(tools(page), "Select passage").click()
  await page.locator("#passage-4").click()
  if (remove) await page.keyboard.press("Control+Shift+x")
  else await button(tools(page), "Save passage").click()
  const form = modal(page)
  await form.getByLabel("Title", { exact: true }).fill("Night shift")
  await form.getByLabel("Note", { exact: true }).fill("Shorter reveal for the late cut")
  await expect(form.getByRole("checkbox", { name: "Share with project editors" })).not.toBeChecked()
  await button(form, remove ? "Cut and save" : "Save a copy").click()
  await expect(shelf(page).locator(".cut-meta h3")).toHaveText("Night shift")
}
async function action(page: Page, name: string) {
  await button(shelf(page), "More actions").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
async function confirm(page: Page, name: string) {
  await button(modal(page), name).click()
  await expect(modal(page)).toHaveCount(0)
}

test("saving a passage is private, searchable, exportable and independent of later script revisions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await capture(page)
  const panel = shelf(page)
  expect(await get(page, p)).toEqual(p)
  expect(await list(page, p)).toMatchObject([
    { title: "Night shift", revision: p.revision, count: 3, shared: false, remove: false, owned: true },
  ])
  const first = p.scenes[0].blocks[2]
  await line(page, 2).fill("That was another boat.")
  await line(page, 2).press("Control+s")
  const query = panel.getByLabel("Search saved passages")
  await query.fill("another boat")
  await expect(panel).toContainText("No matching passages")
  await query.fill("WINDING THE CLOCK")
  await expect(panel.locator(".cut-script")).toContainText(first.text)
  await button(panel, "Copy or export passage").click()
  await expect(modal(page).locator("textarea")).toHaveValue(/@Eli Ward/)
  const download = page.waitForEvent("download")
  await button(modal(page), "Save file").click()
  const text = await readFile(await (await download).path(), "utf8")
  expect(text).toContain(first.text)
  expect(text).not.toContain("Shorter reveal")
  expect(text).not.toContain("another boat")
  await page.keyboard.press("Escape")
  await expect(modal(page)).toHaveCount(0)
  await button(page, "Export").click()
  const projectFile = page.waitForEvent("download")
  await button(modal(page), "Export").click()
  const contents = await readFile(await (await projectFile).path(), "utf8")
  expect(contents).not.toContain("Shorter reveal")
  expect(contents).not.toContain(first.text)
  expect(JSON.parse(contents)).toEqual(await get(page, p))
})

test("cut, restore the original identities, refuse reuse and insert an independent draft instead", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  seed.scenes[0].blocks[2].meta = {
    voice: "recorded",
    status: "final",
    translations: { fr: { text: "Essai", status: "final" } },
  }
  const p = await enter(page, seed)
  const panel = shelf(page)
  await capture(page, true)
  expect((await get(page, p)).scenes[0].blocks).toHaveLength(4)
  await button(panel, "Restore in place").click()
  await confirm(page, "Restore in place")
  await expect(line(page, 2)).toBeFocused()
  expect((await get(page, p)).scenes).toEqual(p.scenes)
  await button(panel, "Restore in place").click()
  await expect(modal(page)).toContainText("Some original IDs are already in the script")
  await expect(button(modal(page), "Restore in place")).toBeDisabled()
  await button(modal(page), "Insert copy").click()
  await confirm(page, "Insert copy")
  await expect(line(page, 3)).toBeFocused()
  const saved = await get(page, p)
  const blocks = saved.scenes[0].blocks
  expect(blocks).toHaveLength(10)
  expect(blocks[3].id).not.toEqual(blocks[2].id)
  expect(blocks[3].meta).toMatchObject({
    status: "draft",
    voice: "pending",
    translations: { fr: { text: "Essai", status: "draft" } },
  })
  await button(tools(page), "Undo").click()
  await expect.poll(async () => (await get(page, p)).scenes).toEqual(p.scenes)
  expect(await list(page, p)).toHaveLength(1)
})

test("archive, reopen and permanently discard an entry without touching the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await enter(page)
  const panel = shelf(page)
  await capture(page)
  await action(page, "Edit passage details")
  await modal(page).getByLabel("Title", { exact: true }).fill("New direction")
  await modal(page).getByText("Share with project editors", { exact: true }).click()
  await expect(modal(page).getByRole("checkbox", { name: "Share with project editors" })).toBeChecked()
  await confirm(page, "Save")
  await expect(panel.locator(".cut-meta h3")).toHaveText("New direction")
  expect((await list(page, p))[0]).toMatchObject({ shared: true, version: 2 })
  for (const discard of [false, true]) {
    await action(page, "Archive passage")
    await confirm(page, "Archive passage")
    await expect(panel).toContainText("Keep a scene fragment here")
    await button(panel, "Filter").click()
    await page.getByRole("menuitem", { name: "Archived passages" }).click()
    await expect(panel.locator(".cut-meta h3")).toHaveText("New direction")
    await expect(button(panel, "Insert copy")).toHaveCount(0)
    if (discard) {
      await action(page, "Delete saved passage")
      await confirm(page, "Delete saved passage")
      await expect(panel).toContainText("No matching passages")
    } else {
      await button(panel, "Return to library").click()
      await confirm(page, "Return to library")
      await expect(panel).toContainText("No matching passages")
      await button(panel, "Clear").click()
      await expect(panel.locator(".cut-meta h3")).toHaveText("New direction")
    }
  }
  expect(await list(page, p)).toEqual([])
  expect(await list(page, p, true)).toEqual([])
  expect(await get(page, p)).toEqual(p)
})

test("a missing speaker requires an explicit mapping before insertion", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  seed.characters.push({ ...seed.characters[0], id: "visitor", name: "Guest" })
  seed.scenes[0].blocks[2].speaker = "visitor"
  const p = await call(page, "save", { project: seed })
  const scene = p.scenes[0]
  await call(page, "cutSave", {
    id: p.id,
    cutId: randomUUID(),
    revision: p.revision,
    sceneId: scene.id,
    blockIds: [scene.blocks[2].id],
    title: "Lost cue",
    note: "",
    remove: false,
  })
  scene.blocks[2].speaker = "eli"
  p.characters = p.characters.filter((c) => c.id !== "visitor")
  await enter(page, p)
  await line(page, 0).press("Control+Alt+x")
  await button(shelf(page), "Insert copy").click()
  const form = modal(page)
  await expect(form).toContainText("Match missing characters")
  await expect(button(form, "Insert copy")).toBeDisabled()
  await form.getByRole("combobox", { name: "Guest" }).fill("Mara Vale")
  await page.getByRole("option").filter({ hasText: "Mara Vale" }).click()
  await confirm(page, "Insert copy")
  await expect(line(page, 1)).toBeFocused()
  expect((await get(page, p)).scenes[0].blocks[1]).toMatchObject({
    speaker: "mara",
    text: scene.blocks[2].text,
  })
})

test("a revoked passage cannot be inserted from an open preview and reviewers have no access", async ({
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

  await capture(page)
  const peer = await browser.newPage(),
    reviewer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await button(peer, p.title).click()
    await line(peer, 0).press("Control+Alt+x")
    await expect(shelf(peer)).toContainText("Keep a scene fragment here")
    await action(page, "Edit passage details")
    const share = modal(page).getByRole("checkbox", { name: "Share with project editors" })
    await share.press("Space")
    await expect(share).toBeChecked()
    await confirm(page, "Save")
    await button(shelf(peer), "Refresh passages").click()
    await expect(button(shelf(peer), "Night shift")).toBeVisible()
    await button(shelf(peer), "Insert copy").click()
    const submit = button(modal(peer), "Insert copy")
    await expect(submit).toBeEnabled()
    await signIn(reviewer, "reviewer")
    expect((await request(reviewer, "cutList", ref, "reviewer")).status()).toBe(403)
    await action(page, "Edit passage details")
    await share.press("Space")
    await expect(share).not.toBeChecked()
    await confirm(page, "Save")
    await submit.click()
    await expect(modal(peer).getByRole("alert")).toBeVisible()
    await button(modal(peer), "Cancel").click()
    await button(shelf(peer), "Refresh passages").click()
    await expect(shelf(peer)).toContainText("Keep a scene fragment here")
    await expect(shelf(peer)).not.toContainText("Shorter reveal")
    expect(await get(page, p)).toEqual(p)
  } finally {
    await peer.close()
    await reviewer.close()
  }
})

test("compact library keeps the reader and insert controls usable in landscape", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await enter(page)
  await page.setViewportSize({ width: 667, height: 375 })
  await capture(page, true)
  const panel = shelf(page)
  await expect(panel.locator(".cut-reading")).toBeVisible()
  expect(await panel.locator(".cut-reading").evaluate((e) => e.clientHeight)).toBeGreaterThan(85)
  await expect(button(panel, "Insert copy")).toBeInViewport({ ratio: 1 })
  await expect(button(panel, "Restore in place")).toBeInViewport({ ratio: 1 })
  await button(panel, "Browse passages").click()
  await button(panel, "Night shift").click()
  await button(panel, "Restore in place").click()
  await confirm(page, "Restore in place")
  expect((await get(page, p)).scenes).toEqual(p.scenes)
  await button(panel, "Close").click()
  await expect(panel).toHaveCount(0)
  expect(await page.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(375)
})

test("a stale cut is rejected atomically and leaves no new library entry", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await enter(page)
  // A second shortcut can arrive before the next animation frame.
  const [focused] = await Promise.all([
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const observer = new MutationObserver(() => {
            const end = document.getElementById("passage-3")
            if (!end) return
            observer.disconnect()
            resolve(document.activeElement === end)
          })
          observer.observe(document.body, { childList: true, subtree: true })
        }),
    ),
    line(page, 2).press("Alt+Shift+ArrowDown"),
  ])
  expect(focused).toBe(true)
  await page.keyboard.press("Control+Shift+x")
  const submit = button(modal(page), "Cut and save")
  await expect(submit).toBeEnabled()
  p.scenes[0].blocks[3].text = "Mara takes a step back."
  const newer = await call(page, "save", { project: p })
  await submit.click()
  await expect(modal(page).getByRole("alert")).toContainText("newer revision")
  expect(await get(page, p)).toEqual(newer)
  expect(await list(page, p)).toEqual([])
})
