import { expect, type Page } from "@playwright/test"
import { makeProject, makeScene, type Project, type Scene } from "../src/model"
import { test, button, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
})
const modal = (page: Page) => page.getByRole("dialog", { name: "Rename character", exact: true })
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
async function start(page: Page, many = false, paged?: "small" | "large") {
  page.setDefaultTimeout(6400)
  page.on("pageerror", (err) => {
    throw err
  })
  const project = makeProject("Evening service", "Observatory")
  project.characters = [
    {
      id: "lead",
      name: "Nia Reed",
      description: "A conductor.",
      color: "#7bb9c6",
      profile: { aliases: "Stationmaster", actor: "Nia Reed" },
    },
    {
      id: "visitor",
      name: "Mia",
      description: "A singer.",
      color: "#76b68a",
      profile: { aliases: "Stationmaster, Len Bell" },
    },
  ]
  const scene = project.scenes[0]
  scene.blocks = [
    {
      id: "entrance",
      kind: "action",
      speaker: "",
      text: "NIA REED arrives. Nia nods to the Stationmaster.",
      emphasis: [{ bold: true, start: 0, end: 8 }],
    },
    {
      id: "call",
      kind: "dialogue",
      speaker: "visitor",
      text: "Nia Reed, is that Nia's suitcase?",
      meta: {
        listener: "lead",
        voice: "recorded",
        status: "final",
        translations: { "en-GB": { text: "Nia Reed, is that your case?", status: "final" } },
      },
    },
    {
      id: "answer",
      kind: "dialogue",
      speaker: "lead",
      text: "No, it's the Stationmaster's.",
      meta: { status: "final", voice: "recorded" },
    },
  ]
  if (many)
    for (let i = 0; i < 70; i++)
      scene.blocks.push({
        id: "beat" + i,
        kind: "action",
        speaker: "",
        text: "Nia Reed enters carriage " + i + ".",
      })
  project.responses = [
    {
      id: "arrival",
      key: "Train.Arrival",
      description: "Private",
      cooldownMs: 0,
      policy: "rotate",
      variants: [{ id: "queue", lineIds: ["call", "answer"], priority: 1, cooldownMs: 0, once: false }],
    },
  ]
  const before = await request(page, "save", { project })
  if (paged) {
    if (paged === "large") {
      for (let i = 1; i <= 520; i++) {
        const station = makeScene("Platform " + i)
        station.notes = ("Unrelated staging notes " + i + " / dawn / night ").repeat(440)
        if (i === 520)
          station.blocks = [
            {
              id: "last",
              kind: "dialogue",
              speaker: "lead",
              text: "Remember Nia Reed.",
              meta: {
                voice: "recorded",
                status: "final",
                translations: { de: { text: "Nia Reed.", status: "final" } },
              },
            },
          ]
        project.scenes.push(station)
      }
      expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    }
    await request(page, "expandScript", { id: before.id, revision: 1, project: { ...project, revision: 1 } })
  }
  await button(page, "Refresh projects").click()
  await button(page, before.title).click()
  if (paged) {
    await button(page.locator(".pg-head"), "Characters").click()
    await page.locator(".sk-list").getByText("Nia Reed", { exact: true }).click()
    await expect(page.locator(".sk-identity")).toContainText("Nia Reed")
  } else await expect(page.locator(".script-pane #b-entrance")).toHaveValue(scene.blocks[0].text)
  return { before, last: project.scenes.at(-1)!, read: () => request(page, "get", { id: before.id }) }
}
async function cast(page: Page) {
  await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
  await expect(page.locator(".cast-name")).toHaveValue("Nia Reed")
  await button(page, "Rename character").click()
  await expect(modal(page)).toBeVisible()
}
const setName = (page: Page, name: string) =>
  modal(page).getByLabel("New display name", { exact: true }).fill(name)

test("select spellings independently, check voice impact and undo one revision", async ({ page, signIn }) => {
  test.setTimeout(52000)
  await signIn(page, "editor")
  const { before, read } = await start(page)
  await cast(page)
  const form = modal(page)
  await setName(page, "HANA WALKER")
  await expect(form.getByLabel("Replace with · 1", { exact: true })).toHaveValue("HANA WALKER")
  await form.getByLabel("Replace with · 1", { exact: true }).fill("Hana Walker")
  await form.getByText("Keep the old name as an alias", { exact: true }).click()
  await button(form, "Nia").click()
  await form.getByLabel("Replace with · 2", { exact: true }).fill("Hana")
  await button(form, "Stationmaster").click()
  await button(form, "Find mentions").click()
  await expect(form.locator(".cn-hit")).toHaveCount(7)
  await expect(form.locator(".cn-filters")).toContainText("This spelling belongs to more than one character.")
  await expect(form.locator(".cn-hit").filter({ hasText: "en-GB" }).getByRole("checkbox")).toHaveCount(0)
  await button(form, "Select filtered matches").click()
  await expect(form).toContainText("Selected across all filters · 4")
  await form.getByRole("checkbox", { name: "Select match · 2", exact: true }).press("Space")
  await expect(form).toContainText("Selected across all filters · 3")
  await button(form, "Review changes").click()
  const changes = form.locator(".cn-compare")
  await expect(changes).toHaveCount(2)
  await expect(changes.first().locator("ins")).toHaveText("HANA WALKER")
  await expect(changes.last().locator("ins")).toHaveText(["Hana Walker", "Hana"])
  await expect(form.locator(".cn-totals dd")).toHaveText(["3", "2", "2", "1", "0"])
  expect(await read()).toEqual(before)
  await button(form, "Apply changes").click()
  await expect(form).toContainText("Character updated")
  const next = await read()
  expect(next.revision).toBe(before.revision + 1)
  expect(next.characters[0]).toMatchObject({
    name: "HANA WALKER",
    id: "lead",
    profile: { actor: "Nia Reed", aliases: "Stationmaster, Nia Reed" },
  })
  expect(next.scenes[0].blocks[0]).toMatchObject({
    text: "HANA WALKER arrives. Nia nods to the Stationmaster.",
    emphasis: [{ bold: true, start: 0, end: 11 }],
  })
  expect(next.scenes[0].blocks[1]).toMatchObject({
    text: "Hana Walker, is that Hana's suitcase?",
    meta: {
      voice: "pickup",
      status: "review",
      listener: "lead",
      translations: { "en-GB": { text: "Nia Reed, is that your case?", status: "review" } },
    },
  })
  expect(next.scenes[0].blocks[2]).toEqual(before.scenes[0].blocks[2])
  expect(next.responses).toEqual(before.responses)
  await button(form, "Undo").click()
  await expect(page.locator(".cast-name")).toHaveValue("Nia Reed")
  await expect.poll(async () => (await read()).revision).toBe(next.revision + 1)
  const restored = await read()
  expect(restored.characters).toEqual(before.characters)
  expect(restored.scenes).toEqual(before.scenes)
})

test("rename only the linked speaker from Edit without changing approved words", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { before, read } = await start(page)
  await page.locator(".script-pane #b-call").focus()
  await button(page, "Edit").click()
  await page.getByRole("menuitem", { name: "Rename character", exact: true }).click()
  const form = modal(page)
  await expect(form.getByLabel("New display name")).toHaveValue("Mia")
  await setName(page, "Anna")
  await button(form, "Change linked credits only").click()
  await expect(form.locator(".cn-totals dd")).toHaveText(["0", "0", "0", "0", "0"])
  await button(form, "Apply changes").click()
  await expect(form).toContainText("Character updated")
  const next = await read()
  expect(next.characters.map((c) => c.name)).toEqual(["Nia Reed", "Anna"])
  expect(next.scenes).toEqual(before.scenes)
  expect(next.responses).toEqual(before.responses)
})

test("select across pages and audit a former name without changing the credits", async ({ page, signIn }) => {
  test.setTimeout(42000)
  await signIn(page, "editor")
  const { before, read } = await start(page, true)
  await cast(page)
  const form = modal(page)
  await page.setViewportSize({ width: 390, height: 790 })
  await button(form, "Add spelling").click()
  await form.getByLabel("Find spelling · 2", { exact: true }).fill("carriage")
  await form.getByLabel("Replace with · 2", { exact: true }).fill("coach")
  await button(form, "Find mentions").click()
  await expect(form.locator(".cn-hit")).toHaveCount(30)
  await expect(button(form, "Review changes")).toBeDisabled()
  const query = form.getByLabel("Filter by scene, speaker or text")
  await query.fill("enters")
  await button(form, "Select filtered matches").click()
  await expect(form).toContainText("Selected across all filters · 70")
  await form
    .locator(".cn-hit")
    .nth(12)
    .evaluate((row) => row.scrollIntoView({ block: "start" }))
  await button(form, "Matches · 31–60").click()
  await expect(form.locator(".cn-hit").first()).toContainText("carriage 15")
  await expect(form.locator(".cn-hit").first()).toBeInViewport({ ratio: 0.9 })
  await query.fill("carriage 69.")
  await button(form, "Clear filtered matches").click()
  await expect(form).toContainText("Selected across all filters · 69")
  await button(form, "Review changes").click()
  const groups = form.locator(".cn-compare")
  await expect(groups).toHaveCount(15)
  await groups.nth(12).evaluate((row) => row.scrollIntoView({ block: "start" }))
  await button(form, "Changed fields · 16–30").click()
  await expect(groups.first()).toContainText("coach 15")
  await expect(groups.first()).toBeInViewport({ ratio: 0.9 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await groups.nth(12).evaluate((row) => row.scrollIntoView({ block: "start" }))
  await button(form, "Changed fields · 31–45").click()
  await expect(groups.first()).toContainText("coach 30")
  await expect(groups.first()).toBeInViewport({ ratio: 0.9 })
  await button(form, "Back").click()
  await expect(form).toContainText("Selected across all filters · 69")
  await button(form, "Review changes").click()
  await button(form, "Apply changes").click()
  await expect(form).toContainText("Character updated")
  const next = await read()
  expect(next.characters).toEqual(before.characters)
  const lines = next.scenes[0].blocks.slice(3)
  expect(lines.filter((b) => b.text.includes("coach"))).toHaveLength(69)
  expect(lines.at(-1)?.text).toBe("Nia Reed enters carriage 69.")
})
test("a conflicting name and a newer revision cannot silently redirect a change", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, read } = await start(page)
  await cast(page)
  await setName(page, "Len Bell")
  const form = modal(page)
  await button(form, "Find mentions").click()
  await expect(form.locator(".cn-note")).toContainText("Mia")
  await page.setViewportSize({ width: 840, height: 490 })
  await expect
    .poll(() => form.locator(".cn-scroll").evaluate((el) => el.clientHeight))
    .toBeGreaterThanOrEqual(180)
  await button(form, "Select filtered matches").click()
  await expect(form).toContainText("Selected across all filters · 2")
  await button(form, "Back").click()
  await button(form, "Change linked credits only").click()
  await expect(form.locator(".cn-totals dd").first()).toHaveText("0")
  await button(form, "Back").click()
  await button(form, "Find mentions").click()
  await expect(form).toContainText("Selected across all filters · 2")
  await button(form, "Review changes").click()
  await expect(form.locator(".cn-compare")).toHaveCount(2)
  const updated = await request(page, "save", { project: { ...before, title: "New work" } })
  await button(form, "Apply changes").click()
  await expect(form.getByRole("alert")).toContainText(/newer revision/i)
  expect(await read()).toEqual(updated)
})

test("paged rename selects distant mentions across empty pages, recovers a lost reply and undoes both scenes", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90_000)
  await signIn(page, "editor")
  const writes: object[] = []
  const positions: number[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "scriptNameScan") positions.push(payload.cursor?.[0] ?? 0)
    if (action === "applyScriptName") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const { before, last } = await start(page, false, "large")
  const id = before.id
  const read = async (revision: number, position: number) =>
    (
      await request<{ scene: Scene }>(page, "scriptScene", {
        id,
        revision,
        position,
        sceneId: position ? last.id : before.scenes[0].id,
      })
    ).scene
  const desk = page.locator(".sk-catalog")
  await button(desk, "Rename character").press("Enter")
  const box = modal(page)
  await expect(box.locator(".cn-profile")).toContainText("Scenes 2")
  await expect(box.locator(".cn-profile")).toContainText("Lines 2")
  await setName(page, "Hana Lane")
  await box.getByText("Keep the old name as an alias", { exact: true }).click()
  await button(box, "Find mentions").click()
  await expect(box.locator(".cn-hit")).toHaveCount(5)
  expect(positions).toEqual([0, 128, 256, 384, 512])
  const query = box.getByLabel("Filter by scene, speaker or text")
  await query.fill("Platform 520")
  await expect(box.locator(".cn-hit")).toHaveCount(2)
  await expect(box.locator(".cn-hit").first()).toContainText("#521 · Platform 520 · Nia Reed")
  await expect(box.locator(".cn-hit").last().getByRole("checkbox")).toHaveCount(0)
  await button(box, "Select filtered matches").click()
  await query.fill("Mia")
  await button(box, "Select filtered matches").click()
  await expect(box).toContainText("Selected across all filters · 2")
  await button(box, "Review changes").click()
  await expect(box.locator(".cn-totals dd")).toHaveText(["2", "2", "4", "2", "0"])
  expect(await read(2, 520)).toEqual(last)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/rename-" + browserName + ".png",
      animations: "disabled",
    })
  await button(box, "Apply changes").press("Enter")
  await expect(box).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({
    id,
    revision: 2,
    ordinals: [1, 3],
    characterId: "lead",
    name: "Hana Lane",
  })
  await expect(desk.locator(".sk-identity")).toContainText("Hana Lane")
  const first = await read(3, 0)
  expect(first.blocks[0]).toEqual(before.scenes[0].blocks[0])
  expect(first.blocks[1]).toMatchObject({
    text: "Hana Lane, is that Nia's suitcase?",
    meta: {
      listener: "lead",
      voice: "pickup",
      translations: { "en-GB": { text: "Nia Reed, is that your case?", status: "review" } },
    },
  })
  expect(first.blocks[2]).toEqual(before.scenes[0].blocks[2])
  expect((await read(3, 520)).blocks[0]).toMatchObject({
    text: "Remember Hana Lane.",
    meta: { voice: "pickup", translations: { de: { text: "Nia Reed.", status: "review" } } },
  })
  const notice = desk.locator(".script-copy-notice")
  await expect(notice).toContainText("Character updated")
  await button(notice, "Undo").click()
  await expect(desk.locator(".sk-identity")).toContainText("Revision 4")
  await expect(desk.locator(".sk-identity")).toContainText("Nia Reed")
  expect(await read(4, 0)).toEqual(before.scenes[0])
  expect(await read(4, 520)).toEqual(last)
})

test("paged rename can cancel a scan, change only credits and reject a stale review", async ({
  page,
  signIn,
  browserName,
}) => {
  await signIn(page, "editor")
  const { before } = await start(page, false, "small")
  const desk = page.locator(".sk-catalog")
  const open = button(desk, "Rename character")
  const box = modal(page)
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  let resume!: () => void
  const waiting = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action === "scriptNameScan") {
      entered()
      await waiting
    }
    await route.continue()
  })
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await expect(open).toBeInViewport({ ratio: 0.99 })
    await expect(button(desk, "Character table")).toBeInViewport({ ratio: 0.99 })
    if (width === 320 && process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/profile-" + browserName + ".png",
        animations: "disabled",
      })
    await expect(button(desk.locator(".sk-top"), "Close")).toBeInViewport({ ratio: 0.99 })
  }
  await open.click()
  await setName(page, "Hana Lane")
  await button(box, "Find mentions").click()
  await started
  await button(box, "Cancel").click()
  resume()
  await expect(box.getByLabel("New display name", { exact: true })).toHaveValue("Hana Lane")
  await button(box, "Change linked credits only").click()
  await expect(box.locator(".cn-totals dd")).toHaveText(["0", "0", "0", "0", "0"])
  await button(box, "Apply changes").click()
  await expect(desk.locator(".sk-identity")).toContainText("Revision 3")
  await open.click()
  await setName(page, "Nia Reed")
  await button(box, "Change linked credits only").click()
  const id = before.id
  await expect(button(box, "Apply changes")).toBeEnabled()
  await request(page, "applyScriptCast", {
    id,
    revision: 3,
    cells: [{ id: "visitor", column: "actor", value: "New actor" }],
  })
  await button(box, "Apply changes").click()
  await expect(box.getByRole("alert")).toContainText("The project changed")
  await expect(button(box, "Apply changes")).toBeDisabled()
  await button(box, "Close").click()
  await expect(desk).toHaveCount(0)
  const after = await request(page, "compactScript", { id, revision: 4 })
  expect(after.characters[0].name).toBe("Hana Lane")
  expect(after.characters[1].profile?.actor).toBe("New actor")
  expect(after.scenes).toEqual(before.scenes)
  expect(after.responses).toEqual(before.responses)
})
