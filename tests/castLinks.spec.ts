import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"

test.use({ managed: true, trace: "off", screenshot: "off", video: "off" })

function project() {
  const p = makeProject("Northern Route", "Crossing")
  p.outline = [{ type: "scene", id: p.scenes[0].id }]
  p.characters = [
    { id: "lee", name: "Lee Moss", color: "#337799", description: "Courier" },
    { id: "jo", name: "Jo Wells", color: "#883344", description: "Receiver" },
  ]
  p.world = {
    templates: [{ id: "source", name: "Archive", color: "#337799", fields: [] }],
    entries: Array.from({ length: 9 }, (_, i) => ({
      id: "e" + i,
      templateId: "source",
      name: "Dispatch " + i,
      description: "Private record " + i,
      tags: "",
      aliases: "",
      values: {},
      assetIds: [],
      status: "draft",
      links: [{ kind: "character", target: i === 8 ? "jo" : "lee", label: "Delivery " + i }],
    })),
  }
  p.events = ["Undated arrival", "The signal", "Unrelated landing"].map((title, i) => ({
    id: "event" + i,
    title,
    description: "",
    color: "#337799",
    status: "draft",
    duration: 5,
    characterIds: [i === 2 ? "jo" : "lee"],
    storylineIds: [],
    after: [],
    branch: "",
    ...(i ? { start: 10 * i } : {}),
  }))
  p.objectives = ["Find shelter", "Recover dispatch"].map((title, i) => ({
    id: "goal" + i,
    title,
    notes: "",
    published: false,
    characterId: i ? "lee" : "jo",
    stages: [
      {
        id: "done" + i,
        title: "Arrival " + i,
        text: "",
        notes: "",
        outcome: "completed",
        mode: "all",
        requires: [],
      },
    ],
  }))
  return p
}

async function call(page: Page, action: string, payload: object, actor: "editor" | "admin" = "editor") {
  const origin = new URL(page.url()).origin
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

async function paged(page: Page, title: string) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Characters").click()
  const cast = page.locator(".sk-catalog")
  await expect(cast.locator(".sk-identity")).toContainText("Lee Moss")
  return cast
}

test("character links follow one project through growth, related editors and compaction", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(120000)
  await signIn(page, "editor")
  const book: Project = await call(page, "save", { project: project() })
  const { id } = book
  const notes = growCastProject(book)
  await call(page, "expandScript", { id, revision: 1, project: book })
  const requests: string[] = []
  const offsets: number[] = []
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/call")) return
    const { action, payload } = r.postDataJSON()
    requests.push(action)
    if (action === "scriptCharacters" && payload.view?.kind === "links") offsets.push(payload.view.offset)
  })
  const cast = await paged(page, book.title)
  const refs = cast.locator(".world-refs")
  await expect(refs).toContainText("World · 8")
  await expect(refs.locator(".world-edge")).toHaveCount(6)
  await expect(refs).not.toContainText("Private record")
  await expect(button(refs, "Objectives · 1")).toBeVisible()
  await expect(button(refs, "Chronology · 2")).toBeVisible()
  const role = cast.getByRole("textbox", { name: "Story role", exact: true })
  await role.fill("Night courier")
  const world = page.locator(".script-world")
  const bar = world.locator("header").first()
  async function back() {
    await button(bar, "Back · Characters").click()
    await expect(world).toHaveCount(0)
    await expect(role).toHaveValue("Night courier")
  }
  async function save(revision: number) {
    await button(bar, "Save").click()
    await expect(bar.locator('small[role="status"]')).toContainText("Revision " + revision)
    await back()
  }
  await button(refs, "Chronology · 2").press("Enter")
  await expect(world.locator(".ce-inspector")).toContainText("The signal")
  await back()
  await button(refs, "Objectives · 1").click()
  await expect(world.locator(".obj-desk")).toContainText("Recover dispatch")
  await back()
  await button(refs, "Next page of matches").click()
  await expect(refs.locator(".world-edge")).toHaveCount(2)
  await expect(refs).toContainText("Archive · Delivery 7")
  await button(refs, "Open · Dispatch 7").scrollIntoViewIfNeeded()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/references-" + browserName + ".png",
      animations: "disabled",
    })
  await button(refs, "Open · Dispatch 7").click()
  await expect(world.locator(".world-panel")).toContainText("Dispatch 7")
  await back()
  await button(refs, "Edit link · Dispatch 7").click()
  const edit = page.getByRole("dialog", { name: "Edit link", exact: true })
  await expect(edit.getByLabel("Relationship")).toHaveValue("Delivery 7")
  await edit.getByLabel("Relationship").fill("Confirmed delivery")
  await button(edit, "Save").click()
  await button(bar, "Undo").click()
  await expect(button(bar, "Save")).toBeDisabled()
  await button(bar, "Redo").click()
  await save(3)
  await button(refs, "Link entry").click()
  const attach = page.getByRole("dialog", { name: "Link entry", exact: true })
  await expect(attach.locator(".world-candidate")).toHaveCount(1)
  await attach.locator(".world-candidate").click()
  await attach.getByLabel("Relationship").fill("Second read")
  await button(attach, "Attach").click()
  await save(4)
  await expect(refs).toContainText("World · 9")
  await button(refs, "Detach · Dispatch 0").click()
  const detach = page.getByRole("dialog", { name: "Detach", exact: true })
  await expect(detach).toContainText("Lee Moss")
  await button(detach, "Detach").click()
  await save(5)
  await expect(refs).toContainText("World · 8")
  await expect(refs).not.toContainText("Dispatch 0")
  await button(cast.locator(".sk-footer"), "Save").click()
  await expect(cast.locator(".sk-footer")).toContainText("Saved")
  await button(cast.locator(".sk-footer"), "Close").click()
  expect(offsets).toContain(6)
  expect(requests).not.toContain("get")
  expect(requests).not.toContain("openProject")
  await call(page, "saveScriptCards", { id, revision: 6, notes })
  const full: Project = await call(page, "compactScript", { id, revision: 7 })
  expect(full.id).toBe(id)
  expect(full.characters[0].profile?.role).toBe("Night courier")
  expect(full.world?.entries[7].links[0].label).toBe("Confirmed delivery")
  expect(full.world?.entries[0].links).toEqual([])
  expect(full.world?.entries[8].links.map((l) => l.target)).toEqual(["jo", "lee"])
  expect(full.events).toEqual(book.events)
  expect(full.objectives).toEqual(book.objectives)
  await page.reload()
  await button(page, book.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
  const sheet = page.locator(".cast-sheet")
  await expect(sheet.locator(".world-refs")).toContainText("World · 8")
  await expect(button(sheet, "Chronology · 2")).toBeVisible()
  await expect(button(sheet, "Objectives · 1")).toBeVisible()
})

test("a delayed character response cannot replace a different profile or its draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const book = project()
  await call(page, "createPagedScript", { project: book })
  let release!: () => void
  const pending = new Promise<void>((r) => (release = r))
  let delayed = false
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (
      action === "scriptCharacters" &&
      payload.view?.kind === "links" &&
      payload.view.characterId === "lee" &&
      !delayed
    ) {
      delayed = true
      const response = await route.fetch()
      await pending
      await route.fulfill({ response }).catch(() => {})
    } else await route.continue()
  })
  try {
    const cast = await paged(page, book.title)
    await expect.poll(() => delayed).toBe(true)
    await cast.locator(".sk-list").getByText("Jo Wells", { exact: true }).click()
    const refs = cast.locator(".world-refs")
    await expect(refs).toContainText("World · 1")
    const role = cast.getByRole("textbox", { name: "Story role", exact: true })
    await role.fill("Temporary draft")
    release()
    await expect(refs).toContainText("Dispatch 8")
    await expect(button(refs, "Chronology · 1")).toBeVisible()
    await expect(role).toHaveValue("Temporary draft")
    await expect(refs).not.toContainText("Delivery 7")
  } finally {
    release()
  }
})

test("a concurrent change prevents navigating stale character links without losing a profile draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const book = project()
  await call(page, "createPagedScript", { project: book })
  const cast = await paged(page, book.title)
  const open = button(cast, "Open · Dispatch 0")
  await expect(open).toBeVisible()
  const role = cast.getByRole("textbox", { name: "Story role", exact: true })
  await role.fill("Earlier draft")
  const entry = { ...book.world!.entries[0], links: [] }
  await call(page, "saveScriptWorld", {
    id: book.id,
    revision: 1,
    templates: [],
    entries: [entry],
    assets: [],
    removeEntries: [],
    removeTemplates: [],
  })
  await open.click()
  const editor = page.locator(".script-world")
  await expect(editor.getByRole("alert")).toBeVisible()
  await expect(editor.locator(".world-panel")).toHaveCount(0)
  await button(editor, "Load latest").click()
  await expect(editor).toHaveCount(0)
  await expect(role).toHaveValue("Earlier draft")
  await expect(button(cast.locator(".sk-footer"), "Save")).toBeDisabled()
  await expect(button(cast.locator(".sk-alert"), "Export")).toBeEnabled()
  await expect(open).toHaveCount(0)
})

for (const trigger of ["visibility", "save"]) {
  test("withdrawing access preserves both drafts on " + trigger, async ({ page, browser, signIn }) => {
    await signIn(page, "admin")
    const book = project()
    const id = book.id
    const owner = (action: string, data: object) => call(page, action, data, "admin")
    await owner("createPagedScript", { project: book })
    async function access(edit: boolean) {
      const { version } = await owner("projectAccess", { id })
      await owner("updateProjectAccess", {
        id,
        version,
        owner: users.admin.username,
        members: edit ? [{ username: users.editor.username, access: "editor" }] : [],
      })
    }
    await access(true)
    const writer = await browser.newPage()
    try {
      await signIn(writer, "editor")
      const cast = await paged(writer, book.title)
      await cast.getByRole("textbox", { name: "Story role", exact: true }).fill("Night courier")
      await button(cast, "Edit link · Dispatch 0").click()
      const edit = writer.getByRole("dialog", { name: "Edit link", exact: true })
      await edit.getByLabel("Relationship").fill("Carried by hand")
      await button(edit, "Save").click()
      const world = writer.locator(".script-world")
      await expect(button(world.locator("header").first(), "Save")).toBeEnabled()
      expect(
        await writer.evaluate(() =>
          window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })),
        ),
      ).toBe(false)
      const guard = writer.getByRole("dialog", { name: "Unsaved changes", exact: true })
      await expect(guard).toHaveCount(1)
      await button(guard, "Close").click()
      await expect(guard).toHaveCount(0)
      await access(false)
      if (trigger === "visibility") {
        await writer.bringToFront()
        await writer.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      } else {
        await button(world.locator("header").first(), "Save").click()
      }
      const download = writer.waitForEvent("download")
      await button(writer, "Download draft").click()
      const patch = JSON.parse(await readFile(await (await download).path(), "utf8"))
      expect(patch.character).toEqual({
        id,
        revision: 1,
        characterId: "lee",
        fields: { profile: { role: "Night courier" } },
      })
      expect(patch.world.entries).toHaveLength(1)
      expect(patch.world.entries[0]).toMatchObject({
        id: "e0",
        links: [{ kind: "character", target: "lee", label: "Carried by hand" }],
      })
      expect(JSON.stringify(patch)).not.toContain("Private record 1")
      expect(JSON.stringify(patch)).not.toContain("Receiver")
      await expect(cast).toHaveCount(0)
      const pageData = await owner("scriptCharacters", {
        id,
        revision: 1,
        view: { kind: "links", characterId: "lee", offset: 0 },
      })
      expect(pageData.rows[0].label).toBe("Delivery 0")
    } finally {
      await writer.close()
    }
  })
}
