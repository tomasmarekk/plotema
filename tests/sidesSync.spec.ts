import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { makeBlock, makeProject, type Project } from "../src/model"
import type { SidesDraft, SidesListing, SidesPlan } from "../src/sidesModel"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const original = "I heard the last train leave."
const revised = "I heard the bridge come down."
const inserted = "The signal turns green."
const conflict =
  "The script or draft has changed. Review script changes or save a separate copy of the draft."

async function call<T>(
  page: Page,
  action: string,
  payload: object,
  actor: "editor" | "successor" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users[actor].username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function prepare(page: Page) {
  const project = makeProject("Night service", "The signal box")
  project.characters = [{ id: "ada", name: "Ada Kent", description: "", color: "#77acbf" }]
  const scene = project.scenes[0]
  scene.blocks = [
    makeBlock("action", "Ada steps away from the stove."),
    makeBlock("dialogue", original, "ada"),
    makeBlock("action", "The kettle whistles."),
  ]
  const saved = await call<Project>(page, "save", { project })
  const plan: SidesPlan = {
    characterId: "ada",
    title: "Night service",
    role: "Signal operator",
    recipient: "Rehearsal room",
    paper: "a4",
    includeHeadings: false,
    revealCast: false,
    highlight: true,
    excerpts: [
      {
        sceneId: scene.id,
        firstId: scene.blocks[0].id,
        lastId: scene.blocks[2].id,
        direction: "After midnight.",
      },
    ],
  }
  const draft = await call<SidesDraft>(page, "sidesSave", {
    id: saved.id,
    revision: saved.revision,
    plan,
    key: randomUUID(),
    version: 0,
    name: "Friday rehearsal",
  })
  const read = (key = draft.key) => call<SidesDraft>(page, "sidesGet", { id: saved.id, key })
  return { saved, draft, read }
}

async function openDraft(page: Page, project: Project, draft: SidesDraft) {
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Actor sides").click()
  await button(page, "Drafts").click()
  await page.locator(".sd-drafts button").filter({ hasText: draft.name }).click()
}

const note = (page: Page) =>
  page.locator(".sd-builder").getByRole("textbox", { name: "Note for the performer" })
const nameField = (page: Page) => page.getByRole("textbox", { name: "Internal draft name" })
const saveDialog = (page: Page) => page.getByRole("dialog", { name: "Save draft", exact: true })

test("reviewing a stale draft shows both revisions and saves the same endpoints only after confirmation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, draft, read } = await prepare(page)
  const blocks = saved.scenes[0].blocks
  blocks[1].text = revised
  blocks.splice(1, 0, makeBlock("action", inserted))
  const current = await call<Project>(page, "save", { project: saved })
  expect(current.revision).toBe(draft.revision + 1)
  await openDraft(page, current, draft)
  const comparison = page.locator(".sd-review")
  await expect(comparison).toBeVisible()
  const columns = comparison.locator(".sd-pair section")
  await expect(columns).toHaveCount(2)
  await expect(columns.first()).toContainText(original)
  await expect(columns.first()).not.toContainText(inserted)
  await expect(columns.last()).toContainText(revised)
  await expect(columns.last()).toContainText(inserted)
  await expect(columns.last()).not.toContainText(original)
  await button(page, "Use current script").click()
  await expect(comparison).toBeHidden()
  await expect(note(page)).toHaveValue(draft.plan.excerpts[0].direction)
  await expect(page.locator(".sd-builder")).toContainText(inserted)
  await expect(page.locator(".sd-builder")).toContainText(revised)
  expect(await read()).toEqual(draft)

  await button(page, "Save draft").click()
  await expect(nameField(page)).toHaveValue(draft.name)
  await button(saveDialog(page), "Save draft").click()
  await expect(nameField(page)).toBeHidden()
  expect(await read()).toMatchObject({
    key: draft.key,
    name: draft.name,
    version: draft.version + 1,
    revision: current.revision,
    plan: draft.plan,
  })
  expect(await call(page, "get", { id: saved.id })).toEqual(current)
})

test("reviewing a concurrent script change preserves unsaved performer notes on the original draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, draft, read } = await prepare(page)
  await openDraft(page, saved, draft)
  const direction = "Listen for the whistle before turning away."
  await expect(note(page)).toHaveValue(draft.plan.excerpts[0].direction)
  await note(page).fill(direction)

  saved.scenes[0].blocks.splice(1, 0, makeBlock("action", inserted))
  const current = await call<Project>(page, "save", { project: saved })
  expect(current.revision).toBe(draft.revision + 1)
  await button(page, "Save draft").click()
  await button(saveDialog(page), "Save draft").click()
  await expect(saveDialog(page).getByRole("alert")).toHaveText(conflict)
  await button(saveDialog(page), "Cancel").click()
  await expect(note(page)).toHaveValue(direction)

  await button(page.locator(".sd-head"), "More actions").click()
  await page.getByRole("menuitem", { name: "Review changes", exact: true }).click()
  const columns = page.locator(".sd-review .sd-pair section")
  await expect(columns).toHaveCount(2)
  await expect(columns.first()).toContainText(original)
  await expect(columns.first()).not.toContainText(inserted)
  await expect(columns.last()).toContainText(inserted)
  await expect(columns.last()).toContainText(original)
  await button(page, "Use current script").click()
  await expect(page.locator(".sd-review")).toBeHidden()
  await expect(page.locator(".sd-builder")).toContainText(inserted)
  await expect(note(page)).toHaveValue(direction)
  expect(await read()).toEqual(draft)

  await button(page, "Save draft").click()
  await expect(nameField(page)).toHaveValue(draft.name)
  await button(saveDialog(page), "Save draft").click()
  await expect(nameField(page)).toBeHidden()
  expect(await read()).toMatchObject({
    key: draft.key,
    name: draft.name,
    revision: current.revision,
    version: draft.version + 1,
    plan: { ...draft.plan, excerpts: [{ ...draft.plan.excerpts[0], direction }] },
  })
  expect(await call(page, "get", { id: current.id })).toEqual(current)
})

test("a competing draft update keeps local performer notes available to save as a separate copy", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const { saved, draft, read } = await prepare(page)
  const { id } = saved
  const { owner, version } = await call<{ owner: string; version: number }>(page, "projectAccess", { id })
  await call(page, "updateProjectAccess", {
    id,
    owner,
    version,
    members: [{ username: users.successor.username, access: "editor" }],
  })
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    await page.bringToFront()
    await openDraft(page, saved, draft)
    const local = "Take a breath before the last word."
    const remote = "Keep the last word short."
    await expect(note(page)).toHaveValue(draft.plan.excerpts[0].direction)
    await note(page).fill(local)
    await button(page, "Save draft").click()
    await expect(nameField(page)).toHaveValue(draft.name)

    const { key, revision, version, name, plan } = await call<SidesDraft>(
      peer,
      "sidesGet",
      { id, key: draft.key },
      "successor",
    )
    plan.excerpts[0].direction = remote
    const newer = await call<SidesDraft>(
      peer,
      "sidesSave",
      { id, key, revision, version, name, plan },
      "successor",
    )
    expect(newer.version).toBe(draft.version + 1)
    await button(saveDialog(page), "Save draft").click()
    await expect(saveDialog(page).getByRole("alert")).toHaveText(conflict)
    await expect(nameField(page)).toHaveValue(draft.name)
    await button(saveDialog(page), "Cancel").click()
    await expect(note(page)).toHaveValue(local)
    expect(await read()).toEqual(newer)

    await button(page.locator(".sd-head"), "More actions").click()
    await page.getByRole("menuitem", { name: "Save a copy", exact: true }).click()
    const copyName = "Friday alternate reading"
    await nameField(page).fill(copyName)
    await button(page.getByRole("dialog", { name: "Save a copy", exact: true }), "Save a copy").click()
    await expect(nameField(page)).toBeHidden()
    const list = await call<SidesListing[]>(page, "sidesList", { id })
    expect(list).toHaveLength(2)
    const copy = list.find((item) => item.name === copyName)!
    expect(copy).toMatchObject({ revision, version: 1 })
    expect(copy.key).not.toBe(draft.key)
    expect((await read(copy.key)).plan.excerpts).toEqual([{ ...draft.plan.excerpts[0], direction: local }])
    expect(await read()).toEqual(newer)
    expect(await call(page, "get", { id })).toEqual(saved)
  } finally {
    await peer.close()
  }
})
