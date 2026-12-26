import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

function command(page: Page, actor: keyof typeof users, action: string, payload: object) {
  const origin = new URL(page.url()).origin
  return page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users[actor].username },
  })
}

const project = (page: Page) => button(page, "The Last Signal")
const accessDialog = (page: Page) => page.getByRole("dialog", { name: "Project access" })

async function capture(page: Page, name: string) {
  await page.mouse.move(1, 1)
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/" + name + ".png", animations: "disabled" })
}

async function saveAccess(page: Page) {
  const access = accessDialog(page)
  await button(access, "Save changes").click()
  await expect(access).toHaveCount(0)
}

async function expectProjects(page: Page) {
  await page.bringToFront()
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible({ timeout: 14000 })
}

// Global editor CSS must not squeeze the table beside the heading or hide the title.
async function checkProjectLayout(page: Page) {
  const heading = await page.getByRole("heading", { name: "Projects", exact: true }).boundingBox()
  const table = await page.locator(".project-table").boundingBox()
  expect(table!.y).toBeGreaterThan(heading!.y + heading!.height)
  await expect(project(page)).toBeInViewport({ ratio: 0.95 })
  const fits = await page.locator(".project-desk").evaluate((el) => el.scrollWidth <= el.clientWidth)
  expect(fits).toBe(true)
}

test("the same editor can own a project and review another until its admin changes access", async ({
  signIn,
  browser,
  page: admin,
}) => {
  test.setTimeout(50000)
  await signIn(admin, "admin")
  await button(admin, "Sample project").click()
  await expect(admin.locator(".scene-title")).toHaveText("The Night Watch")
  const [sample] = await (await command(admin, "admin", "list", {})).json()
  expect(sample).toMatchObject({ title: "The Last Signal", access: "owner" })
  const ref = { id: sample.id }

  const editor = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const access = accessDialog(admin)
  try {
    await signIn(editor, "editor")
    await expect(button(editor, "Sample project")).toBeVisible()
    await expect(project(editor)).toHaveCount(0)
    expect((await command(editor, "editor", "openProject", ref)).status()).toBe(403)
    await button(editor, "New project").click()
    const create = editor.getByRole("dialog", { name: "New project" })
    await create.getByLabel("Title").fill("Private treatment")
    await button(create, "Create").click()
    await expect(button(editor, "Project access")).toBeVisible()
    const [privateProject] = await (await command(editor, "editor", "list", {})).json()
    expect(privateProject).toMatchObject({ title: "Private treatment", access: "owner" })

    await button(admin, "Project access").click()
    const find = access.getByLabel("Find people")
    for (const user of [users.reviewer, users.editor]) {
      await find.fill(user.username)
      await button(access, "Add · " + user.displayName).click()
    }
    await find.clear()
    await expect(button(access, "Role · Alex Martin")).toContainText("Reviewer")
    await saveAccess(admin)
    await signIn(reviewer, "reviewer")
    await reviewer.setViewportSize({ width: 390, height: 780 })
    await expect(project(reviewer)).toBeVisible()
    await checkProjectLayout(reviewer)
    await expect(button(reviewer, "New project")).toHaveCount(0)
    await expect(button(reviewer, "Read script · The Last Signal")).toHaveCount(0)
    await expect(reviewer.getByText("Private treatment")).toHaveCount(0)
    const other = await command(reviewer, "reviewer", "get", { id: privateProject.id })
    expect(other.status()).toBe(403)
    await project(reviewer).click()
    await expect(reviewer.locator(".reviewer-page")).toContainText("Fog swallows")

    await editor.reload()
    await expect(button(editor, "Private treatment")).toBeVisible()
    await expect(button(editor, "Read script · Private treatment")).toBeVisible()
    await expect(button(editor, "Read script · The Last Signal")).toHaveCount(0)
    await expect(editor.getByRole("row").filter({ hasText: "The Last Signal" })).toContainText("Reviewer")
    await capture(editor, "projects")
    await checkProjectLayout(editor)
    await button(editor.locator(".project-tools"), "Role").click()
    await editor.getByRole("menuitem", { name: "Reviewer", exact: true }).click()
    await expect(button(editor, "Private treatment")).toHaveCount(0)
    await project(editor).click()
    await expect(editor.locator(".reviewer-page")).toContainText("Fog swallows")
    await expect(editor.locator(".workbench-bar")).toHaveCount(0)
    expect((await command(editor, "editor", "history", ref)).status()).toBe(403)

    // Both clients stay signed in across a promotion and a revocation.
    await button(admin, "Project access").click()
    await button(access, "Role · Alex Martin").click()
    await admin.getByRole("menuitem", { name: "Editor", exact: true }).click()
    await expect(button(access, "Role · Alex Martin")).toContainText("Editor")
    await capture(admin, "project-access")
    await button(access, "Remove · Sam Lee").click()
    await saveAccess(admin)
    expect((await command(reviewer, "reviewer", "reviewList", ref)).status()).toBe(403)
    expect(await (await command(reviewer, "reviewer", "list", {})).json()).toEqual([])
    await expectProjects(reviewer)
    await expect(project(reviewer)).toHaveCount(0)
    await expect(reviewer.locator(".reviewer-page")).toHaveCount(0)

    await expectProjects(editor)
    await project(editor).click()
    await expect(editor.locator(".scene-title")).toHaveText("The Night Watch")
    await expect(button(editor, "Project access")).toHaveCount(0)
    expect((await command(editor, "editor", "projectAccess", ref)).status()).toBe(403)
    const line = editor.locator(".manuscript .paragraph textarea").first()
    const text = "Fog covers the east window first."
    await line.fill(text)
    await expect(editor.locator(".save-state")).toHaveText("Saved")
    const saved = await (await command(admin, "admin", "openProject", ref)).json()
    expect(saved.project.scenes[0].blocks[0].text).toBe(text)

    // A disconnected writer can keep the unsaved draft when access is removed.
    await editor.context().setOffline(true)
    const unsaved = "A bell sounds twice through the fog."
    await line.fill(unsaved)
    await expect(button(editor, "Try again")).toBeVisible()
    await button(admin, "Project access").click()
    await button(access, "Remove · Alex Martin").click()
    await saveAccess(admin)
    await editor.bringToFront()
    await editor.context().setOffline(false)
    const recover = button(editor, "Download draft")
    await expect(recover).toBeVisible({ timeout: 14000 })
    const file = editor.waitForEvent("download")
    await recover.click()
    const draft = JSON.parse(await readFile(await (await file).path(), "utf8"))
    expect(draft.scenes[0].blocks[0].text).toBe(unsaved)
    await expectProjects(editor)
    await expect(button(editor, "Private treatment")).toBeVisible()
    await expect(project(editor)).toHaveCount(0)
    const current = await (await command(admin, "admin", "openProject", ref)).json()
    expect(current.project).toEqual(saved.project)
  } finally {
    await Promise.all([editor.close(), reviewer.close()])
  }
})

async function sharedSample(admin: Page, signIn: (page: Page, actor: "admin") => Promise<void>) {
  await signIn(admin, "admin")
  await button(admin, "Sample project").click()
  await expect(admin.locator(".scene-title")).toHaveText("The Night Watch")
  const [{ id }] = await (await command(admin, "admin", "list", {})).json()
  const head = async () => (await (await command(admin, "admin", "openProject", { id })).json()).project
  async function grant(access: "editor" | "reviewer" | null) {
    const { owner, version } = await (await command(admin, "admin", "projectAccess", { id })).json()
    const members = access ? [{ username: users.editor.username, access }] : []
    expect((await command(admin, "admin", "updateProjectAccess", { id, owner, version, members })).ok()).toBe(true)
  }
  await grant("editor")
  return { grant, head }
}

for (const delay of ["receipt", "conflict", "recovery read"]) {
  test("a late " + delay + " cannot restart Full autosave after access returns", async ({
    signIn, browser, page: admin,
  }) => {
    test.setTimeout(45000)
    const { grant, head } = await sharedSample(admin, signIn)
    const editor = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    let release!: () => void
    const delayed = new Promise<void>((resolve) => { release = resolve })
    try {
      await signIn(editor, "editor")
      await project(editor).click()
      const line = editor.locator(".manuscript .paragraph textarea").first()
      await expect(line).toBeEditable()
      if (delay === "conflict") {
        // A change elsewhere allows normal scene reconciliation while the editor is open.
        const peer = await head()
        peer.scenes[1].notes = "Check the light."
        expect((await command(admin, "admin", "save", { project: peer })).ok()).toBe(true)
      }
      const writes: string[] = []
      let held = false
      await editor.route("**/api/call", async (route) => {
        const { action } = route.request().postDataJSON()
        const write = action === "saveScenes" || action === "save"
        if (write) writes.push(action)
        if (held || !(write || (delay === "recovery read" && action === "get"))) return route.continue()
        const response = await route.fetch()
        if (write && delay === "recovery read") {
          expect(response.ok()).toBe(true)
          return route.abort("failed")
        }
        expect(response.status()).toBe(delay === "conflict" ? 409 : 200)
        held = true
        await delayed
        await route.fulfill({ response })
      })
      await line.fill("The first bell rings.")
      if (delay === "recovery read") await button(editor, "Try again").click()
      await expect.poll(() => held).toBe(true)
      const before = await head()
      const later = "The second bell is still a private draft."
      await line.fill(later)
      await grant(null)
      await editor.evaluate(() => window.dispatchEvent(new Event("online")))
      const recover = button(editor, "Download draft")
      await expect(recover).toBeVisible({ timeout: 14000 })
      await expect(line).toHaveCount(0)
      await grant("editor")
      const finished = editor.waitForEvent("requestfinished", (req) =>
        req.url().endsWith("/api/call") && req.postDataJSON().action === (delay === "recovery read" ? "get" : "saveScenes"))
      release()
      await finished
      const file = editor.waitForEvent("download")
      await recover.click()
      expect(await readFile(await (await file).path(), "utf8")).toContain(later)
      expect(writes).toEqual(["saveScenes"])
      expect(await head()).toEqual(before)
    } finally {
      release()
      await editor.close()
    }
  })
}

for (const outcome of ["unsent", "newer", "confirmed"]) {
  test("resume a Full draft after access returns · " + outcome, async ({ signIn, browser, page: admin }) => {
    test.setTimeout(45000)
    const { grant, head } = await sharedSample(admin, signIn)
    const editor = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    const cs = outcome === "unsent"
    const local = "A bell sounds twice through the fog. The fog’s getting thicker."
    const peer = "The lens turns in the moonlight."
    try {
      await signIn(editor, "editor")
      if (cs) {
        await editor.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
        await editor.reload()
      }
      await project(editor).click()
      const line = editor.locator(".manuscript .paragraph textarea").first()
      const original = (await head()).scenes[0].blocks[0]
      await expect(line).toHaveValue(original.text)
      const writes: string[] = []
      await editor.route("**/api/call", async (route) => {
        const { action } = route.request().postDataJSON()
        if (!["save", "saveScenes", "mergeApply"].includes(action)) return route.continue()
        writes.push(action)
        if (writes.length > 1) return route.continue()
        if (outcome === "confirmed") expect((await route.fetch()).ok()).toBe(true)
        await route.abort("failed")
      })
      await line.fill(local)
      await expect(button(editor, cs ? "Zkusit znovu" : "Try again")).toBeVisible()
      await grant(null)
      await editor.evaluate(() => window.dispatchEvent(new Event("online")))
      const download = button(editor, cs ? "Stáhnout koncept" : "Download draft")
      await expect(download).toBeVisible({ timeout: 14000 })
      if (cs) await editor.setViewportSize({ width: 360, height: 740 })
      const modal = editor.getByRole("dialog")
      if (process.env.PLOTEMA_VIEW_SHOTS) await capture(editor, "full-rejoin-" + outcome)
      const resume = button(editor, cs ? "Pokračovat v psaní" : "Resume writing")
      await expect(resume).toBeInViewport()
      await expect(download).toBeInViewport()
      expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      if (cs) {
        await editor.keyboard.press("Escape")
        await expect(button(editor, "Zahodit")).toBeVisible()
        await editor.keyboard.press("Escape")
        await resume.focus()
        await expect(resume).toBeFocused()
        await editor.keyboard.press("Enter")
        await expect(modal.getByRole("alert")).toContainText("oprávnění")
        await expect(download).toBeEnabled()
        await editor.setViewportSize({ width: 1440, height: 960 })
      }
      if (outcome === "newer") {
        await grant("reviewer")
        await resume.click()
        await expect(modal.getByRole("alert")).toContainText("permission")
        await expect(line).toHaveCount(0)
        const theirs = await head()
        theirs.scenes[0].blocks[0].text = peer
        theirs.scenes[1].notes = "Check the light."
        expect((await command(admin, "admin", "save", { project: theirs })).ok()).toBe(true)
      }
      const before = await head()
      await grant("editor")
      await resume.click()
      await expect(line).toHaveValue(local)
      const status = editor.locator(".save-state")
      if (outcome === "newer") {
        const merge = editor.getByRole("dialog", { name: "Merge changes" })
        await expect(merge).toContainText(peer)
        await expect(merge).toContainText(local)
        await button(merge, "Keep mine").click()
        await button(merge, "Review result").click()
        expect(await head()).toEqual(before)
        expect(writes).toEqual(["saveScenes"])
        await button(merge, "Save merge").click()
      } else if (outcome === "unsent") {
        await expect(status).toHaveText("Neuložené změny")
        // Switching tabs before deciding must not publish the restored draft.
        await editor.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, value: true })
          document.dispatchEvent(new Event("visibilitychange"))
          Reflect.deleteProperty(document, "hidden")
        })
        await expect(status).toHaveText("Neuložené změny")
        expect(await head()).toEqual(before)
        expect(writes).toEqual(["saveScenes"])
        await editor.keyboard.press("Control+s")
      }
      await expect(status).toHaveText(cs ? "Uloženo" : "Saved")
      const saved = await head()
      expect(saved.revision).toBe(before.revision + (outcome === "confirmed" ? 0 : 1))
      expect(saved.scenes[0].blocks[0]).toMatchObject({ id: original.id, text: local })
      expect(saved.scenes[1]).toEqual(before.scenes[1])
      if (outcome === "confirmed") expect(writes).toEqual(["saveScenes"])
      else {
        expect(writes).toEqual(["saveScenes", outcome === "newer" ? "mergeApply" : "saveScenes"])
        await editor.keyboard.press("Control+z")
        await expect(line).toHaveValue(before.scenes[0].blocks[0].text)
        await editor.keyboard.press("Control+y")
        await expect(line).toHaveValue(local)
        await expect(status).toHaveText(cs ? "Uloženo" : "Saved")
      }
      await editor.reload()
      await project(editor).click()
      await expect(line).toHaveValue(local)
      expect((await head()).scenes).toEqual(saved.scenes)
    } finally {
      await editor.close()
    }
  })
}

test("owner reconciles an administrator's invitation before transferring ownership", async ({
  signIn,
  browser,
  page: owner,
}) => {
  test.setTimeout(50000)
  await signIn(owner, "editor")
  await button(owner, "Sample project").click()
  await expect(owner.locator(".scene-title")).toHaveText("The Night Watch")
  const [sample] = await (await command(owner, "editor", "list", {})).json()
  const ref = { id: sample.id }
  const admin = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const successor = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const access = accessDialog(owner)
  try {
    await button(owner, "Project access").click()
    await button(access, "Add · Noa Klein").click()
    await signIn(admin, "admin")
    await button(admin, "Project access · The Last Signal").click()
    await button(accessDialog(admin), "Add · Sam Lee").click()
    await saveAccess(admin)

    // Saving a stale full list must not remove the other person's invitation.
    await button(access, "Save changes").click()
    await button(access, "Reload access").click()
    await expect(button(access, "Remove · Sam Lee")).toBeVisible()
    await button(access, "Add · Noa Klein").click()
    await button(access, "Role · Noa Klein").click()
    await owner.getByRole("menuitem", { name: "Transfer ownership", exact: true }).click()
    await button(owner, "Transfer ownership").click()
    await saveAccess(owner)
    await expect(button(owner, "Project access")).toHaveCount(0)
    await expect(owner.locator(".scene-title")).toHaveText("The Night Watch")
    expect((await command(owner, "editor", "projectAccess", ref)).status()).toBe(403)

    await signIn(successor, "successor")
    await project(successor).click()
    await expect(button(successor, "Project access")).toBeVisible()
    const updated = await (await command(successor, "successor", "projectAccess", ref)).json()
    expect(updated.owner).toBe(users.successor.username)
    expect(updated.members).toEqual([
      { username: users.editor.username, access: "editor" },
      { username: users.reviewer.username, access: "reviewer" },
    ])
    expect(updated.version).toBe(3)
  } finally {
    await Promise.all([admin.close(), successor.close()])
  }
})

test("a reviewer can keep unsent writing without downloading the project's quoted passages", async ({
  signIn,
  browser,
  page: owner,
}) => {
  await signIn(owner, "editor")
  await button(owner, "Sample project").click()
  const access = accessDialog(owner)
  await button(owner, "Project access").click()
  await button(access, "Add · Sam Lee").click()
  const find = access.getByLabel("Find people")
  await find.fill("sam")
  await find.press("Enter")
  await expect(button(access, "Save changes")).toBeEnabled()
  await saveAccess(owner)
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  try {
    await signIn(reviewer, "reviewer")
    await project(reviewer).click()
    await button(reviewer.locator(".review-panel"), "Comment on scene").click()
    const ownText = "Does the station still have power?"
    await reviewer.getByLabel("Comment", { exact: true }).fill(ownText)
    await button(owner, "Project access").click()
    await button(access, "Remove · Sam Lee").click()
    await saveAccess(owner)
    await reviewer.bringToFront()
    const keep = button(reviewer, "Download unsent comments")
    await expect(keep).toBeVisible({ timeout: 14000 })
    // Escape in the last recovery prompt must not delete the only copy.
    await reviewer.keyboard.press("Escape")
    await expect(button(reviewer, "Discard")).toBeVisible()
    await button(reviewer, "Cancel").click()
    await expect(keep).toBeVisible()
    const file = reviewer.waitForEvent("download")
    await keep.click()
    expect(await readFile(await (await file).path(), "utf8")).toBe("Comment\n" + ownText)
    await expectProjects(reviewer)
    await expect(project(reviewer)).toHaveCount(0)
    await expect(reviewer.locator(".reviewer-page")).toHaveCount(0)
  } finally {
    await reviewer.close()
  }
})
