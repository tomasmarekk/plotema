import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { type Project, splitScene } from "../src/model"
import { type Revision } from "../src/historyModel"
import { test, button, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

async function call<T = Project>(
  page: Page,
  action: string,
  payload: object,
  actor: "editor" | "admin" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const save = (page: Page, project: Project, actor: "editor" | "admin" = "editor") =>
  call(page, "save", { project }, actor)
const dialog = (page: Page, name = "Version history") => page.getByRole("dialog", { name, exact: true })
const event = (page: Page, n: number) =>
  page.locator(".rev-body:not([hidden]) .rev-row").filter({ has: page.getByText("#" + n, { exact: true }) })
const option = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
async function enter(page: Page) {
  await button(page, "Refresh projects").click()
  await button(page, "The Last Signal").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
}
async function line(page: Page, n: number) {
  await button(page, "More actions " + n).click()
  await option(page, "Line history").click()
  await expect(dialog(page, "Line history")).toBeVisible()
}
async function capture(page: Page, label: string) {
  if (!process.env.PLOTEMA_HISTORY_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/history-" + label + ".png", animations: "disabled" })
}
const earlier = "North Point, this is the Meridian. The fog’s closing in. Is the lamp still turning?"
const today = "North Point, this is the Meridian. We’ve lost the coast. Is your light still turning?"

test("file a checkpoint on a colleague's save, compare two checkpoints and restore one line", async ({
  page,
  browser,
  signIn,
}) => {
  const admin = await browser.newPage()
  try {
    await signIn(page, "editor")
    await signIn(admin, "admin")
    const script = example()
    script.scenes[0].blocks[2].meta!.voice = "pending"
    script.scenes[0].blocks[2].meta!.status = "review"
    let p = await save(page, script)
    const { id } = p
    p.scenes[0].blocks[2].text = earlier
    p = await save(admin, p, "admin")
    p.scenes[0].blocks[4].text = "Eli? Say my name."
    p.scenes[0].blocks[2].text = today
    p = await save(page, p)
    await call(
      admin,
      "checkpointCreate",
      {
        id,
        revision: 3,
        name: "Dialogue lock",
        note: "Send the revised exchange to the cast.",
        color: "mint",
      },
      "admin",
    )
    p.scenes[0].blocks[2].meta = {
      ...p.scenes[0].blocks[2].meta,
      assignee: "Morgan",
      voice: "recorded",
      status: "final",
      translations: { es: { text: "¿Sigue encendida la luz?", status: "final" } },
    }
    p = await save(admin, p, "admin")
    p.scenes[0].notes = "Hold on the receiver until the second call."
    p = await save(page, p)
    await enter(page)
    await button(page, "Version history").click()
    const history = dialog(page)
    await event(page, 2).click()
    await expect(history.locator(".rev-stamp")).toContainText("Kit Allen")
    await button(history, "Name this version").click()
    const form = page.getByRole("dialog", { name: /Name this version/ })
    await form.getByLabel("Checkpoint name").fill("First table read")
    await form
      .getByLabel("Release notes")
      .fill("Keep the fog cue. Give Mara a beat before she recognises the caller.")
    await button(form, "Gold").click()
    await capture(page, "file")
    await button(form, "Create checkpoint").click()
    await expect(form).toHaveCount(0)
    await expect(history.locator(".rev-stamp")).toContainText("Filed by Alex Martin")
    const revisions = await call<Revision[]>(page, "history", { id })
    expect(revisions).toHaveLength(5)
    expect(revisions[3]).toMatchObject({
      author: { username: "kit" },
      checkpoint: { author: { username: "alex" }, color: "gold" },
    })
    await history.getByLabel("Find a version, author or note").fill("@kit recognises")
    await expect(history.locator(".rev-row")).toHaveCount(1)
    await history.getByLabel("Find a version, author or note").fill("")
    await button(history, "Filter").click()
    await button(history, "All authors").click()
    await option(page, "Kit Allen · @kit").click()
    await expect(history.locator(".rev-row")).toHaveCount(2)
    await button(history, "All authors").click()
    await option(page, "All authors").click()
    await button(history, "Filter").click()
    await history.locator(".rev-tabs button").last().click()
    await expect(history.locator(".rev-row")).toHaveCount(2)
    await history.locator(".rev-against").click()
    await page.locator(".rev-picker .rev-row").filter({ hasText: "Dialogue lock" }).click()
    await expect(history.locator(".impact")).toContainText("#2 → #3")
    await expect(history.locator(".impact mark").first()).toBeVisible()
    await history.locator(".rev-tabs button").first().click()
    await capture(page, "pair")
    await button(history, "All changes").click()
    await expect(history.locator(".merge-changes")).toContainText("Eli? Say my name.")
    await button(history, "Lines").click()
    await button(history, "Line history").first().click()
    const details = dialog(page, "Line history")
    await expect(details.locator(".rev-texts")).toContainText(earlier)
    await expect(details.locator(".rev-credit")).toContainText("Alex Martin · @alex · #3")
    await expect(details.locator(".rev-timeline .rev-row:visible")).toHaveCount(4)
    await event(page, 4).click()
    await button(details, "Inspect changes").click()
    const inspection = page.getByRole("dialog", { name: /Inspect changes/ })
    await expect(inspection.locator(".rev-delta")).toContainText("Recorded")
    await expect(inspection.locator(".rev-delta")).toContainText("Morgan")
    await capture(page, "inspection")
    await button(inspection, "Close").click()
    await details.getByText("Wording changes only").click()
    await expect(details.locator(".rev-timeline .rev-row:visible")).toHaveCount(3)
    await event(page, 2).click()
    await expect(details.locator(".rev-approvals")).toContainText("Recorded → Pickup")
    await expect(details.locator(".rev-approvals")).toContainText("es →")
    await capture(page, "line")
    await button(details, "Restore wording").click()
    await expect(details).toHaveCount(0)
    const result = await call(page, "get", { id })
    expect(result.revision).toBe(6)
    expect(result.scenes[0].blocks[2]).toMatchObject({
      text: earlier,
      meta: {
        status: "review",
        voice: "pickup",
        assignee: "Morgan",
        translations: { es: { status: "review" } },
      },
    })
    expect(result.scenes[0].blocks[4]).toEqual(p.scenes[0].blocks[4])
    expect(result.scenes[0].notes).toEqual(p.scenes[0].notes)
    const head = (await call<Revision[]>(page, "history", { id }))[0]
    expect(head).toMatchObject({ operation: "restoreText", author: { username: "alex" }, sourceRevision: 2 })
    await page.keyboard.press("Control+z")
    await expect(page.locator(".manuscript .paragraph textarea").nth(2)).toHaveValue(today)
    await expect(page.locator(".save-state")).toHaveText("Saved")
    expect((await call(page, "get", { id })).scenes).toEqual(p.scenes)
  } finally {
    await admin.close()
  }
})

test("track a split scene through the dialogue grid and recover just the selected language", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const orig = example()
  orig.scenes[0].blocks[2].meta = {
    voice: "recorded",
    status: "final",
    translations: {
      es: { text: "Aquí el Meridian.", status: "final" },
      de: { text: "Hier spricht die Meridian.", status: "final" },
    },
  }
  let p = await save(page, orig)
  const { id } = p
  const scene = p.scenes[0]
  p = await save(page, splitScene(p, scene.id, scene.blocks[1].id, "The voice on the line"))
  const moved = p.scenes[1].blocks.find((b) => b.id === scene.blocks[2].id)!
  moved.meta!.translations!.es.text = "Habla el Meridian."
  p = await save(page, p)
  await enter(page)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  const grid = page.locator(".production-grid")
  await button(grid, "Translation · Source").click()
  await option(page, "Español").click()
  // Wait for the translated row before entering its history with the keyboard.
  await expect(option(page, "Español")).toBeHidden()
  await expect(grid.getByRole("columnheader", { name: "Español" })).toBeVisible()
  await expect(button(grid, "Habla el Meridian. · Edit cell · " + moved.id)).toHaveText("Habla el Meridian.")
  const history = button(grid, "Line history · " + moved.id)
  await history.focus()
  await expect(history).toBeFocused()
  await page.keyboard.press("Enter")
  const details = dialog(page, "Line history")
  await expect(details.locator(".rev-locale")).toHaveText("es")
  await expect(event(page, 2)).toContainText("Moved")
  await event(page, 1).click()
  await expect(details.locator(".rev-texts")).toContainText("The voice on the line")
  await capture(page, "translation")
  await button(details, "Restore wording").click()
  await expect(details).toHaveCount(0)
  const final = await call(page, "get", { id })
  moved.meta!.translations!.es = { text: "Aquí el Meridian.", status: "review" }
  expect(final.scenes[1].blocks.find((b) => b.id === moved.id)).toEqual(moved)
  expect(final.outline).toEqual(p.outline)
  await expect(grid).toContainText("Aquí el Meridian.")
})

test("history on a branching choice preserves current rules and target", async ({ page, signIn }) => {
  await signIn(page, "editor")
  let p = await save(page, example())
  const optionNow = p.scenes[0].choices[0]
  const label = optionNow.label
  optionNow.label = "Pick up the receiver"
  optionNow.target = "log"
  optionNow.logic!.effects[0].value = 1
  p = await save(page, p)
  await enter(page)
  await button(page, "More actions · " + optionNow.label).click()
  await option(page, "Line history").click()
  await event(page, 2).click()
  await button(dialog(page, "Line history"), "Inspect changes").click()
  const inspection = page.getByRole("dialog", { name: /Inspect changes/ })
  await expect(inspection.locator(".rev-delta")).toContainText("A Familiar Voice")
  await expect(inspection.locator(".rev-delta")).toContainText("Trust")
  await button(inspection, "Close").click()
  await event(page, 1).click()
  await button(dialog(page, "Line history"), "Restore wording").click()
  await expect(dialog(page, "Line history")).toHaveCount(0)
  expect((await call(page, "get", { id: p.id })).scenes[0].choices[0]).toEqual({ ...optionNow, label })
})

test("a stale history view cannot overwrite a newer draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  let p = await save(page, example())
  p.scenes[0].blocks[2].text = today
  p = await save(page, p)
  await enter(page)
  await line(page, 3)
  await event(page, 1).click()
  p.scenes[0].blocks[2].text = earlier
  p = await save(page, p)
  const details = dialog(page, "Line history")
  await button(details, "Restore wording").click()
  await expect(details.getByRole("alert")).toContainText("A newer version is available")
  await expect(button(details, "Restore wording")).toBeDisabled()
  await button(details, "Close").click()
  expect(await call(page, "get", { id: p.id })).toEqual(p)
})

test("skip empty legacy pages and recover an earlier wording across a long publication run", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  let p = await save(page, example())
  for (let n = 2; n <= 33; n++) {
    p.scenes[0].notes = "Read " + n
    if (n === 33) p.scenes[0].blocks[2].text = today
    p = await save(page, p)
  }
  await enter(page)
  await button(page, "Version history").click()
  await dialog(page).getByLabel("Find a version, author or note").fill("#1")
  await expect(dialog(page).locator(".rev-row")).toHaveCount(1)
  await event(page, 1).click()
  await expect(dialog(page).locator(".impact")).toContainText("#1 → #33")
  await button(dialog(page), "Close").click()
  // Model an upgrade where the line index has gaps. Use the actual history
  // endpoint for all event data and simulate only its empty cursor pages.
  const cursors: number[] = []
  await page.route("**/api/call", async (route) => {
    const request = route.request().postDataJSON()
    if (request.action !== "lineHistory") return route.continue()
    const before = request.payload.before
    cursors.push(before ?? 0)
    if (!before) {
      const response = await route.fetch()
      const { entries } = await response.json()
      expect(entries.map((e: { revision: number }) => e.revision)).toEqual([33, 1])
      return route.fulfill({ response, json: { entries: [entries[0]], nextBefore: 31 } })
    }
    if (before > 11) return route.fulfill({ json: { entries: [], nextBefore: before - 10 } })
    return route.continue()
  })
  await line(page, 3)
  const detail = dialog(page, "Line history")
  await button(detail, "Load earlier changes").click()
  await event(page, 1).click()
  expect(cursors).toEqual([0, 31, 21, 11])
  await expect(button(detail, "Load earlier changes")).toHaveCount(0)
  await button(detail, "Restore wording").click()
  await expect(detail).toHaveCount(0)
  const final = await call(page, "get", { id: p.id })
  expect(final.revision).toBe(34)
  expect(final.scenes[0].notes).toBe("Read 33")
  expect(final.scenes[0].blocks[2].text).toBe(example().scenes[0].blocks[2].text)
})
