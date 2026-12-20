import { expect, type Page } from "@playwright/test"
import { makeProject, makeBlock, makeChoice, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  viewport: { width: 1360, height: 850 },
  screenshot: "off",
  video: "off",
  trace: "off",
})

function project() {
  const p = makeProject("After the crossing", "West platform")
  const [first] = p.scenes
  const last = makeScene("Departure hall")
  p.characters = [{ id: "m", name: "Mia Rush", description: "Station manager", color: "#adbeea" }]
  first.blocks = [makeBlock("dialogue", "Is there another train?", "m")]
  last.blocks = [
    makeBlock("action", "The shutters slide open."),
    makeBlock("dialogue", "We have until midnight.", "m"),
  ]
  first.choices = [makeChoice(last.id, "Check the departures")]
  p.scenes.push(last)
  return p
}

async function api<T>(
  p: Page,
  action: string,
  payload: object,
  actor: "editor" | "admin" = "editor",
): Promise<T> {
  const origin = new URL(p.url()).origin
  const response = await p.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

const save = (p: Page, project: Project, actor: "editor" | "admin" = "editor") =>
  api<Project>(p, "save", { project }, actor)
const panel = (p: Page) => p.getByRole("dialog", { name: "Project activity", exact: true })
const activity = (page: Page) => button(page, "Project activity")
async function open(page: Page, story: Project) {
  await button(page, "Refresh projects").click()
  await button(page, story.title).click()
  await expect(page.locator(".scene-title")).toHaveText(story.scenes[0].title)
  await expect(activity(page)).toBeVisible()
}
async function setup(page: Page) {
  const p = await save(page, project())
  await open(page, p)
  return p
}
function revise(story: Project) {
  const draft = structuredClone(story)
  draft.scenes[0].blocks[0].text = "Is there a later train?"
  draft.scenes[1].blocks[1].text = "We have until sunrise."
  draft.characters[0].description = "Night manager"
  return draft
}

test("two editors opt into a shared scene, navigate to it and review saved changes", async ({
  page,
  browser,
  signIn,
}) => {
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  try {
    await signIn(page, "editor")
    const p = await setup(page)
    await signIn(peer, "admin")
    await open(peer, p)
    await activity(page).click()
    await expect(panel(page)).toContainText("No other editors")
    await expect(panel(page).getByRole("checkbox")).not.toBeChecked()
    await activity(peer).click()
    await panel(peer).getByText("Share my current scene", { exact: true }).click()
    await expect(panel(peer).getByRole("checkbox", { name: "Share my current scene" })).toBeChecked()
    await expect(panel(peer).getByRole("checkbox", { name: "Share my cursor" })).not.toBeChecked()
    await expect(panel(page).locator(".sa-person")).toContainText("Kit Allen", { timeout: 14000 })
    await expect(panel(page).locator(".sa-person")).toContainText("In your scene")
    await peer.keyboard.press("Escape")
    await button(peer, "Departure hall").first().click()
    await expect(peer.locator(".scene-title")).toHaveText("Departure hall")
    await expect(panel(page).locator(".sa-person")).toContainText("Departure hall", { timeout: 14000 })
    await panel(page).locator(".sa-person").click()
    await expect(page.locator(".scene-title")).toHaveText("Departure hall")
    expect(await api(page, "get", { id: p.id })).toEqual(p)
    await peer.locator("#b-" + p.scenes[1].blocks[1].id).fill("We have until sunrise.")
    await expect(activity(page)).toContainText("#2", { timeout: 16000 })
    await activity(page).click()
    const view = panel(page)
    await expect(view.locator(".sa-saves")).toContainText("Kit Allen")
    await expect(view.locator(".impact")).toContainText("sunrise")
    await expect(view.locator(".impact")).toContainText("midnight")
    await button(view, "Load and open here").click()
    await expect(page.locator("#b-" + p.scenes[1].blocks[1].id)).toHaveValue("We have until sunrise.")
    await expect(button(page, "Undo")).toBeDisabled()
    await activity(peer).click()
    await panel(peer).getByText("Share my current scene", { exact: true }).click()
    await expect(panel(peer).getByRole("checkbox")).not.toBeChecked()
    await activity(page).click()
    await expect(panel(page).locator(".sa-person")).toHaveCount(0, { timeout: 12000 })
    expect((await api<Project>(page, "get", { id: p.id })).revision).toBe(2)
  } finally {
    await peer.close()
  }
})

test("a save after comparison cannot silently replace the reviewed revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const next = await save(page, revise(p))
  await activity(page).click()
  const view = panel(page)
  await expect(view.locator(".impact article")).toHaveCount(2)
  await button(view, "Current scene").click()
  await expect(view.locator(".impact article")).toHaveCount(1)
  await expect(view.locator(".impact")).toContainText("later")
  await button(view, "All changes").click()
  await expect(view.locator(".merge-changes")).toContainText("Night manager")
  await button(view, "Lines").click()
  const another = structuredClone(next)
  another.scenes[1].blocks[1].text = "The ferry leaves at dawn."
  // Place the other save between the click and the guarded fetch. This
  // exercises the revision check even if polling has yet to observe it.
  let last: Project | undefined
  await page.route("**/api/call", async (route) => {
    const body = route.request().postDataJSON()
    if (!last && body.action === "get" && !body.payload.revision) last = await save(page, another)
    await route.continue()
  })
  await button(view, "Load revision #2").click()
  await expect(view.getByRole("alert")).toContainText("Another version was saved")
  await expect(view.locator(".impact")).not.toContainText("dawn")
  await expect(page.locator("#b-" + p.scenes[0].blocks[0].id)).toHaveValue("Is there another train?")
  await button(view, "Refresh comparison").click()
  await expect(view.locator(".impact")).toContainText("dawn")
  for (const width of [1152, 780, 390, 320]) {
    await page.setViewportSize({ width, height: 744 })
    await expect
      .poll(() =>
        view.evaluate((e) =>
          Math.max(
            ...[e, ...e.querySelectorAll(".modal__body,.sa-content,.sa-compare,.sa-people")].map(
              (x) => x.scrollWidth - x.clientWidth,
            ),
          ),
        ),
      )
      .toBeLessThan(2)
  }
  await button(view, "Load revision #3").click()
  await expect(view).toBeHidden()
  await expect(page.locator("#b-" + p.scenes[0].blocks[0].id)).toHaveValue("Is there a later train?")
  expect(await api(page, "get", { id: p.id })).toEqual(last)
})

test("unsaved wording survives activity checks and stays available for merging", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const head = await save(page, revise(p))
  const first = page.locator("#b-" + p.scenes[0].blocks[0].id)
  await first.fill("Our last departure is tomorrow.")
  await expect(button(page, "Review changes")).toBeVisible({ timeout: 10000 })
  await activity(page).click()
  const view = panel(page)
  await expect(view).toContainText("Your draft has unsaved changes")
  await expect(view.getByRole("button", { name: /Load revision/ })).toHaveCount(0)
  await button(view, "Review changes").click()
  await expect(view).toBeHidden()
  await expect(page.getByRole("dialog").last()).toContainText("Our last departure is tomorrow.")
  expect(await api(page, "get", { id: p.id })).toEqual(head)
})

test("loading an incoming line opens its new scene and focuses the revised paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const original = p.scenes[0].blocks[0]
  const draft = structuredClone(p)
  draft.scenes[0].blocks = [makeBlock("action", "The train pulls in.")]
  draft.scenes[1].blocks.unshift(
    ...Array.from({ length: 24 }, (_, i) => makeBlock("action", "Platform " + (i + 1))),
  )
  draft.scenes[1].blocks.push({ ...original, text: "We could take the bus." })
  await save(page, draft)
  await activity(page).click()
  const view = panel(page)
  await expect(button(view, "Current scene")).toBeVisible()
  await button(view, "Current scene").click()
  const moved = view.locator(".impact article").filter({ hasText: "We could take the bus." })
  await expect(moved).toContainText("Departure hall")
  await button(moved, "Load and open here").click()
  await expect(page.locator(".scene-title")).toHaveText("Departure hall")
  await expect(page.locator("#b-" + original.id)).toBeFocused()
  await expect(page.locator("#b-" + original.id)).toBeInViewport()
  await expect(activity(page)).toHaveAttribute("data-state", "quiet")
  await page.setViewportSize({ width: 320, height: 740 })
  await expect.poll(() => activity(page).evaluate((e) => e.getBoundingClientRect().width)).toBeLessThan(42)
})

test("save only changed scenes, keep edits in flight and persist undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const first = p.scenes[0]
  const line = page.locator("#b-" + first.blocks[0].id)
  const writes: { action: string; payload: { revision: number; scenes: Project["scenes"] } }[] = []
  const ready = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  await page.route("**/api/call", async (route) => {
    const body = route.request().postDataJSON()
    if (body.action === "saveScenes" || body.action === "save") {
      writes.push(body)
      if (writes.length === 1) {
        ready.resolve()
        await resume.promise
      }
    }
    await route.continue()
  })
  try {
    await line.fill("One more train.")
    await page.keyboard.press("Control+s")
    await ready.promise
    await line.fill("One more train. Then we leave.")
  } finally {
    resume.resolve()
  }
  const state = page.locator(".save-state")
  await expect(state).toHaveText("Saved")
  expect(writes.map((row) => row.action)).toEqual(["saveScenes", "saveScenes"])
  for (const [i, { payload }] of writes.entries()) {
    expect(Object.keys(payload).sort()).toEqual(["id", "revision", "scenes"])
    expect(payload.revision).toBe(p.revision + i)
    expect(payload.scenes.map((s) => s.id)).toEqual([first.id])
  }
  const current = () => api<Project>(page, "get", { id: p.id })
  const saved = await current()
  expect(saved.scenes[0].blocks[0].text).toBe("One more train. Then we leave.")
  expect(saved.scenes[1]).toEqual(p.scenes[1])
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect(state).toHaveText("Saved")
  expect((await current()).scenes[0].blocks[0].text).toBe(await line.inputValue())
})

test("recover a lost save response without writing twice or losing a later edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const line = page.locator("#b-" + p.scenes[0].blocks[0].id)
  const writes: number[] = []
  await page.route("**/api/call", async (route) => {
    const body = route.request().postDataJSON()
    if (body.action === "saveScenes") {
      writes.push(body.payload.revision)
      if (writes.length < 3) {
        const sent = await route.fetch()
        expect(sent.status()).toBe(200)
        await route.abort()
        return
      }
    }
    await route.continue()
  })
  const retry = button(page.locator(".problem[role=alert]"), "Try again")
  const state = page.locator(".save-state")
  await line.fill("One more train.")
  await page.keyboard.press("Control+s")
  await retry.click()
  await expect(state).toHaveText("Saved")
  expect(writes).toEqual([p.revision])
  await line.fill("The last train is here.")
  await page.keyboard.press("Control+s")
  await expect(retry).toBeVisible()
  await line.fill("The last train is here. Go!")
  await page.keyboard.press("Control+s")
  await expect(state).toHaveText("Saved")
  expect(writes).toEqual([p.revision, p.revision + 1, p.revision + 2])
  const saved = await api<Project>(page, "get", { id: p.id })
  expect(saved.revision).toBe(p.revision + 3)
  expect(saved.scenes[0].blocks[0].text).toBe("The last train is here. Go!")
})

test("a dropped write cannot acknowledge a different edit on a new head", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const line = page.locator("#b-" + p.scenes[0].blocks[0].id)
  let writes = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action === "saveScenes" && ++writes === 1) {
      await route.abort()
      return
    }
    await route.continue()
  })
  await line.fill("Local draft.")
  await page.keyboard.press("Control+s")
  const retry = button(page.locator(".problem[role=alert]"), "Try again")
  await expect(retry).toBeVisible()
  const remote = await save(page, revise(p))
  await retry.click()
  await expect(button(page, "Review changes")).toBeVisible()
  expect(writes).toBe(1)
  await expect(line).toHaveValue("Local draft.")
  expect(await api<Project>(page, "get", { id: p.id })).toEqual(remote)
})

test("keep an unconfirmed edit through a second outage and retry against the original base", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const line = page.locator("#b-" + p.scenes[0].blocks[0].id)
  const writes: number[] = []
  const interrupted = Promise.withResolvers<void>()
  let offline = true
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScenes") {
      writes.push(payload.revision)
      if (offline) return route.abort()
    }
    if (action === "get" && payload.id === p.id && offline && writes.length) {
      await route.abort()
      interrupted.resolve()
      return
    }
    await route.continue()
  })
  await line.fill("Keep the ticket.")
  await page.keyboard.press("Control+s")
  const retry = button(page.locator(".problem[role=alert]"), "Try again")
  await retry.click()
  await interrupted.promise
  await expect(page.locator(".save-state")).toHaveText("Unsaved changes")
  await expect(line).toHaveValue("Keep the ticket.")
  expect(writes).toEqual([p.revision])
  offline = false
  await retry.click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect(writes).toEqual([p.revision, p.revision])
  const saved = await api<Project>(page, "get", { id: p.id })
  expect(saved.revision).toBe(p.revision + 1)
  expect(saved.scenes[0].blocks[0].text).toBe("Keep the ticket.")
})

test("rewriting an approved line in a large screenplay updates the reader, recording and translation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const draft = project()
  const line = draft.scenes[0].blocks[0]
  line.meta = {
    status: "final",
    voice: "recorded",
    translations: { fr: { text: "Un autre train ?", status: "final" } },
  }
  for (let i = 0; i < 96; i++) {
    const scene = makeScene("Stop " + (i + 1))
    scene.notes = "Wait for the green signal. ".repeat(128)
    draft.scenes.push(scene)
  }
  const p = await save(page, draft)
  await open(page, p)
  const writes: string[] = []
  page.on("request", (r) => {
    if (r.method() !== "POST" || !r.url().endsWith("/api/call")) return
    const { action } = r.postDataJSON()
    if (action === "saveScenes" || action === "save") writes.push(action)
  })
  const input = page.locator("#b-" + line.id)
  const edited = "Do we have time to catch the last train?"
  await input.fill(edited)
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect(writes).toEqual(["saveScenes"])
  const selected = await api<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: p.id,
    revision: p.revision + 1,
    position: 0,
    sceneId: p.scenes[0].id,
  })
  expect(selected.scene.blocks[0]).toMatchObject({
    id: line.id,
    text: edited,
    meta: {
      voice: "pickup",
      status: "review",
      translations: { fr: { text: "Un autre train ?", status: "review" } },
    },
  })
  const head = await api<Project>(page, "get", { id: p.id })
  expect(head.scenes[0]).toEqual(selected.scene)
  expect(head.scenes.slice(1)).toEqual(p.scenes.slice(1))
  await page.getByRole("button", { name: /^Projects · .+/ }).click()
  await page.getByRole("menuitem", { name: "Projects", exact: true }).click()
  await button(page, "Read script · " + p.title).click()
  await expect(page.locator(".script-browser .read-chapter")).toContainText(edited)
})

test("two writers can save different scenes and undo only their own work", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const peer = await browser.newPage()
  const first = "#b-" + p.scenes[0].blocks[0].id
  const second = "#b-" + p.scenes[1].blocks[1].id
  const head = () => api<Project>(page, "get", { id: p.id })
  try {
    await signIn(peer, "admin")
    await open(peer, p)
    await button(peer, "Departure hall").first().click()
    await peer.locator(second).fill("We have until noon.")
    await peer.keyboard.press("Control+s")
    await expect(peer.locator(".save-state")).toHaveText("Saved")
    await page.bringToFront()
    await page.locator(first).fill("Is the platform clear?")
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    const merged = await head()
    expect(merged.revision).toBe(p.revision + 2)
    expect(merged.scenes[0].blocks[0].text).toBe("Is the platform clear?")
    expect(merged.scenes[1].blocks[1].text).toBe("We have until noon.")
    await page.keyboard.press("Control+z")
    await expect(page.locator(first)).toHaveValue(p.scenes[0].blocks[0].text)
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    const undone = await head()
    expect(undone.scenes).toEqual([p.scenes[0], merged.scenes[1]])
    await button(page, "Redo").click()
    await page.keyboard.press("Control+s")
    await expect(page.locator(".save-state")).toHaveText("Saved")
    expect((await head()).scenes).toEqual(merged.scenes)
    await button(page, "Departure hall").first().click()
    await expect(page.locator(second)).toHaveValue("We have until noon.")
    await expect(button(page, "Review changes")).toHaveCount(0)
  } finally {
    await peer.close()
  }
})

for (const overlap of [false, true]) {
  test(
    "reconcile a delayed save while typing in " + (overlap ? "the peer's scene" : "the local scene"),
    async ({ page, signIn }) => {
      await signIn(page, "editor")
      const p = await setup(page)
      const other = structuredClone(p)
      other.scenes[1].blocks[1].text = "The train just left."
      await save(page, other)
      const line = (index: number) => page.locator("#b-" + p.scenes[index].blocks[index].id)
      const ready = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      await page.route("**/api/call", async (route) => {
        const { action, payload } = route.request().postDataJSON()
        if (action !== "saveScenes" || !payload.reconcile) return route.continue()
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        expect((await response.json()).incoming).toEqual([other.scenes[1]])
        ready.resolve()
        await resume.promise
        await route.fulfill({ response })
      })
      try {
        await line(0).fill("Will they wait?")
        await page.keyboard.press("Control+s")
        await ready.promise
        if (overlap) await button(page, "Departure hall").first().click()
        await line(overlap ? 1 : 0).fill("Just five more minutes.")
      } finally {
        resume.resolve()
      }
      if (overlap) {
        await expect(button(page, "Review changes")).toBeVisible()
        await expect(line(1)).toHaveValue("Just five more minutes.")
      } else {
        await expect(page.locator(".save-state")).toHaveText("Saved")
        await expect(line(0)).toHaveValue("Just five more minutes.")
      }
      const head = await api<Project>(page, "get", { id: p.id })
      expect(head.revision).toBe(p.revision + (overlap ? 2 : 3))
      expect(head.scenes[0].blocks[0].text).toBe(overlap ? "Will they wait?" : "Just five more minutes.")
      expect(head.scenes[1]).toEqual(other.scenes[1])
    },
  )
}

test("recover a lost reconciliation response without writing again", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await setup(page)
  const other = structuredClone(p)
  other.scenes[1].blocks[1].text = "They signalled from the bridge."
  await save(page, other)
  let attempts = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScenes") {
      attempts++
      if (payload.reconcile) {
        expect((await route.fetch()).status()).toBe(200)
        await route.abort()
        return
      }
    }
    await route.continue()
  })
  await page.locator("#b-" + p.scenes[0].blocks[0].id).fill("Do you have my ticket?")
  await page.keyboard.press("Control+s")
  await button(page.locator(".problem"), "Try again").click()
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await button(page, "Departure hall").first().click()
  await expect(page.locator("#b-" + p.scenes[1].blocks[1].id)).toHaveValue(other.scenes[1].blocks[1].text)
  expect(attempts).toBe(2)
  expect((await api<Project>(page, "get", { id: p.id })).revision).toBe(p.revision + 2)
})

test("read the merged scenes in the activity panel, open one and clear the list without a save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const draft = project()
  for (const name of ["Signal box", "The old bridge", "First light", "The missing passenger", "Last stop"]) {
    draft.scenes.push(makeScene(name))
  }
  const p = await save(page, draft)
  await open(page, p)
  const other = structuredClone(p)
  for (const scene of other.scenes.slice(1)) scene.notes = "A radio plays in the distance."
  await save(page, other)
  const first = page.locator("#b-" + p.scenes[0].blocks[0].id)
  await first.fill("Has anyone seen the conductor?")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  const head = await api<Project>(page, "get", { id: p.id })
  head.scenes[1].blocks[1].text = "Someone is on the footbridge."
  await save(page, head)
  await first.fill("Has anyone seen the guard?")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  await expect(activity(page)).toHaveAttribute("data-state", "integrated")
  await expect(activity(page).getByRole("status")).toHaveText("Merged scenes · 6")
  await activity(page).click()
  const view = panel(page)
  const list = view.getByRole("region", { name: "Merged scenes" })
  await expect(list.locator(".sa-integrated-scene")).toHaveCount(5)
  const departure = list.getByRole("button", { name: /Departure hall/ })
  await expect(departure).toContainText("#5")
  for (const width of [1360, 390, 320]) {
    await page.setViewportSize({ width, height: 740 })
    await expect.poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await button(list, "Merged scenes · 6–6").click()
  await expect(list.locator(".sa-integrated-scene")).toContainText("Last stop")
  await button(list, "Merged scenes · 1–5").click()
  await departure.click()
  await expect(view).toHaveCount(0)
  await expect(page.locator(".scene-title")).toHaveText("Departure hall")
  await expect(page.locator("#b-" + p.scenes[1].blocks[1].id)).toHaveValue("Someone is on the footbridge.")
  await activity(page).click()
  await button(view, "Mark as read").click()
  await expect(list).toHaveCount(0)
  await expect(activity(page)).toHaveAttribute("data-state", "quiet")
  expect((await api<Project>(page, "get", { id: p.id })).revision).toBe(5)
})

test("script cursors require sharing the same scene and disappear after another revision", async ({
  page, browser, signIn,
}) => {
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  try {
    await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
    await signIn(page, "editor")
    const p = await setup(page)
    await signIn(peer, "admin")
    await open(peer, p)
    const first = "#b-" + p.scenes[0].blocks[0].id
    const marker = page.locator(".sa-caret")
    await activity(peer).click()
    await panel(peer).getByText("Share my current scene", { exact: true }).click()
    await panel(peer).getByText("Share my cursor", { exact: true }).click()
    await peer.keyboard.press("Escape")
    await peer.locator(first).evaluate((line: HTMLTextAreaElement) => {
      line.focus()
      line.setSelectionRange(2, 8, "backward")
    })
    await activity(page).click()
    await expect(panel(page).locator(".sa-person")).toContainText("Kit Allen")
    await expect(marker).toHaveCount(0)
    await panel(page).getByText("Share my current scene", { exact: true }).click()
    await expect(panel(page).locator(".sa-person")).toContainText("Line 1")
    await panel(page).locator(".sa-person").click()
    await expect(panel(page)).not.toBeVisible()
    await expect(marker).toBeVisible()
    await expect(page.locator(".sa-tags")).toHaveText("@kit")
    await expect(page.locator(first)).toBeFocused()
    const left = (await marker.boundingBox())!.x
    await peer.locator(first).evaluate((line: HTMLTextAreaElement) => line.setSelectionRange(18, 18))
    await expect.poll(() => marker.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(left + 15)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/standard.png", animations: "disabled"})
    await button(page, "Departure hall").first().click()
    await expect(page.locator(".scene-title")).toHaveText("Departure hall")
    await expect(page.locator(".sa-tags")).toHaveCount(0)
    await button(page, "West platform").first().click()
    await expect(marker).toBeVisible()
    await peer.locator(first).fill("Is there a late service?")
    await expect(marker).toHaveCount(0)
    await expect(activity(page)).toContainText("#2")
    await expect(page.locator(".sa-tags")).toHaveCount(0)
    await expect(page.locator(first)).toHaveValue(p.scenes[0].blocks[0].text)
    expect((await api<Project>(page,"get",{id:p.id})).revision).toEqual(2)
  } finally {
    await peer.close()
  }
})
