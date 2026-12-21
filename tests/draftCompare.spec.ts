import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
import { growCastProject } from "./castGrowth"
test.use({
  managed: true,
  trace: "off",
  video: "off",
  screenshot: "off",
  viewport: { width: 1360, height: 822 },
})
const dialog = (p: Page) => p.getByRole("dialog").last()
const desk = (p: Page) => p.locator(".cd-desk")
async function request<T>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const r = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(r.status()).toBe(200)
  return r.json()
}
function fixture() {
  const p = makeProject("Night shift", "Terminal")
  p.characters = [
    { id: "mira", name: "Mira", color: "#2255ee", description: "Night shift supervisor" },
    { id: "sol", name: "Sol", color: "#fabe11", description: "" },
  ]
  const [s] = p.scenes
  s.blocks = [
    makeBlock("action", "Rain drums against the windows."),
    makeBlock("dialogue", "The last bus is due at two.", "mira"),
    makeBlock("dialogue", "We can still make it.", "sol"),
  ]
  const gate = makeScene("West gate")
  gate.blocks = [
    makeBlock("action", "Lights in the distance."),
    makeBlock("dialogue", "Not this time.", "sol"),
  ]
  const bridge = makeScene("Bridge")
  bridge.blocks = [makeBlock("action", "Midnight.")]
  s.choices = [makeChoice(gate.id, "Check the route"), makeChoice(bridge.id, "Walk to the bridge")]
  gate.choices = [makeChoice(bridge.id, "Walk"), makeChoice(s.id, "Go back")]
  p.scenes.push(gate, bridge)
  return p
}
async function open(page: Page, p: Project) {
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Compare draft", exact: true }).click()
  if (p.revision > 1) {
    await dialog(page).getByRole("combobox").fill("#1")
    await page.getByRole("option", { name: /#1/ }).click()
  }
  await button(dialog(page), "Continue").click()
}
async function file(page: Page, name: string, content: string) {
  await dialog(page)
    .locator("input[type=file]")
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) })
}
async function setup(page: Page) {
  const base = await request<Project>(page, "save", { project: fixture() })
  const local = structuredClone(base)
  const line = local.scenes[0].blocks[1]
  line.text = "The last ferry is due at two."
  line.meta = {
    voice: "recorded",
    status: "final",
    translations: { fr: { text: "Le dernier ferry arrive à deux heures.", status: "final" } },
  }
  local.scenes[0].blocks[0].text = "Rain on the windows."
  const head = await request<Project>(page, "save", { project: local })
  const incoming = structuredClone(base)
  const s = incoming.scenes[0]
  s.blocks[1].text = "The last bus is due at three."
  s.blocks[2].text = "We still have time."
  s.choices[1].label = "Wait on the bridge"
  incoming.scenes[1].blocks[1].text = "No, not again."
  incoming.scenes[1].choices[0].target = s.id
  incoming.scenes[2].blocks = [makeBlock("action", "A new ending.")]
  await open(page, head)
  await file(
    page,
    "Night shift.plotema",
    JSON.stringify({ format: "plotema-1", project: incoming, media: {} }),
  )
  await button(dialog(page), "Compare").click()
  await expect(desk(page)).toBeVisible()
  return { head, incoming }
}

const get = (page: Page, p: Project) => request<Project>(page, "get", { id: p.id })
const selectEdits = (page: Page) => desk(page).getByRole("button", { name: /Select matching edits/ })
const review = (page: Page) => desk(page).getByRole("button", { name: /Review result/ })

test("Compare draft combines two authors' changes, invalidates approvals once and undoes the batch", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head } = await setup(page)
  const ui = desk(page)
  await expect(ui.locator(".cd-item[data-state=local]")).toContainText("Rain on the windows.")
  await ui.locator(".cd-item[data-state=context]").click()
  await expect(button(ui, "Use incoming")).toHaveCount(0)
  await ui.locator(".cd-item[data-state=conflict]").click()
  await button(ui, "Combine wording").click()
  await dialog(page)
    .getByRole("button", { name: /Use combined text/ })
    .click()
  await expect(dialog(page).getByRole("textbox")).toHaveValue("The last ferry is due at three.")
  await button(dialog(page), "Save").click()
  await expect(selectEdits(page)).toHaveAccessibleName(/3$/)
  await selectEdits(page).click()
  await review(page).click()
  await expect(dialog(page).locator(".cd-totals b")).toHaveText(["4", "4", "1", "1", "1"])
  await expect(dialog(page).locator(".cd-final ins")).toHaveText([
    "The last ferry is due at three.",
    "We still have time.",
    "Wait on the bridge",
    "No, not again.",
  ])
  expect(await get(page, head)).toEqual(head)
  await button(dialog(page), "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  const expected = structuredClone(head.scenes)
  const line = expected[0].blocks[1]
  line.text = "The last ferry is due at three."
  line.meta!.voice = "pickup"
  line.meta!.status = "review"
  line.meta!.translations!.fr.status = "review"
  expected[0].blocks[2].text = "We still have time."
  expected[0].choices[1].label = "Wait on the bridge"
  expected[1].blocks[1].text = "No, not again."
  expect(saved.scenes).toEqual(expected)
  expect(saved.revision).toBe(3)
  expect(saved.characters).toEqual(head.characters)
  expect(await request(page, "list", {})).toHaveLength(1)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get(page, head)).scenes).toEqual(head.scenes)
})

test("Compare draft protects a teammate's changes between review and save", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { head } = await setup(page)
  const ui = desk(page)
  await ui.locator(".cd-item").filter({ hasText: "No, not again." }).click()
  await button(ui, "Custom wording").click()
  await dialog(page).getByRole("textbox").fill("Please, not again.")
  await button(dialog(page), "Save").click()
  await selectEdits(page).click()
  await review(page).click()
  await expect(dialog(page).locator(".cd-final")).toHaveCount(3)
  head.scenes[0].notes = "Keep the rain cue."
  head.scenes[0].blocks[2].text = "We have a few minutes."
  const latest = await request<Project>(page, "save", { project: head })
  await button(dialog(page), "Apply changes").click()
  await button(desk(page), "Check latest revision").click()
  await button(dialog(page), "Continue").click()
  await expect(desk(page).locator(".cd-item[data-state=conflict]")).toHaveCount(2)
  await expect(review(page)).toBeDisabled()
  await expect(selectEdits(page)).toHaveAccessibleName(/1$/)
  await ui.locator(".cd-item").filter({ hasText: "Earlier wording" }).click()
  const earlier = button(ui, "Earlier wording")
  const aligned = () =>
    earlier.evaluate((el) => {
      const arrow = el.querySelector("svg")!.getBoundingClientRect()
      const label = el.querySelector("span")!.getBoundingClientRect()
      return (
        arrow.width >= 12 &&
        arrow.right + 3 <= label.left &&
        Math.abs(arrow.y + arrow.height / 2 - (label.y + label.height / 2)) <= 1
      )
    })
  await expect.poll(aligned).toBe(true)
  await earlier.click()
  await expect(earlier).toHaveAttribute("aria-expanded", "true")
  await expect.poll(aligned).toBe(true)
  await button(ui, "Restore wording").click()
  await expect(dialog(page).getByRole("textbox")).toHaveValue("Please, not again.")
  await button(dialog(page), "Save").click()
  await selectEdits(page).click()
  await review(page).click()
  await button(dialog(page), "Apply changes").click()
  await expect(desk(page)).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.scenes[0].notes).toEqual(latest.scenes[0].notes)
  expect(saved.scenes[0].blocks).toEqual(latest.scenes[0].blocks)
  expect(saved.scenes[1].blocks[1].text).toEqual("Please, not again.")
})

test("Compare draft matches a renamed Twee passage and updates its dialogue in place", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const head = await request<Project>(page, "save", { project: fixture() })
  await open(page, head)
  await button(dialog(page), "Paste Twee").click()
  await dialog(page)
    .getByRole("textbox")
    .fill(
      ":: Depot\nMira: A new morning.\nSol: We can still make it.\n[[Check the route->West gate]]\n:: West gate\nLights in the distance.",
    )
  await button(dialog(page), "Preview").click()
  const tw = page.locator(".tw-desk")
  await button(tw, "Characters").click()
  await button(dialog(page), "All").click()
  await button(dialog(page), "Save").click()
  await button(tw, "Review import").click()
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await button(ui, "Match scenes").click()
  await dialog(page).getByRole("combobox").last().fill("Terminal")
  await page.getByRole("option", { name: /Terminal/ }).click()
  await button(dialog(page), "Save").click()
  await ui.locator(".cd-item").filter({ hasText: "A new morning." }).click()
  await button(ui, "Use incoming").click()
  await review(page).click()
  await button(dialog(page), "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const expected = structuredClone(head.scenes)
  expected[0].blocks[1].text = "A new morning."
  expect((await get(page, head)).scenes).toEqual(expected)
})

test("Compare draft requires individual confirmation for positional and manual matches", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = makeProject("Night shift", "Bridge")
  original.scenes[0].blocks = [makeBlock("action", "A light."), makeBlock("action", "A footstep.")]
  const head = await request<Project>(page, "save", { project: original })
  const draft = makeProject("Night shift", "Bridge")
  draft.scenes[0].blocks = [makeBlock("action", "A quiet footstep."), makeBlock("action", "A thin beam.")]
  await open(page, head)
  await file(page, "Bridge.json", JSON.stringify(draft))
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await expect(ui.locator(".cd-item[data-state=check]")).toHaveCount(2)
  await expect(selectEdits(page)).toBeDisabled()
  await button(ui, "Use incoming").click()
  await button(ui, "Match lines").click()
  await dialog(page).getByRole("combobox").fill("footstep")
  await page.getByRole("option", { name: /footstep/ }).click()
  await button(dialog(page), "Save").click()
  await expect(ui.locator(".cd-version.current")).toContainText("A footstep.")
  await expect(review(page)).toBeDisabled()
  await expect(selectEdits(page)).toBeDisabled()
  await button(ui, "Use incoming").click()
  await review(page).click()
  await button(dialog(page), "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.scenes[0].blocks.map((b) => b.text)).toEqual(["A light.", "A quiet footstep."])
})

test("Compare draft keeps search, selection and pagination usable in narrow layouts", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = makeProject("Morning service", "Station")
  p.scenes[0].blocks = Array.from({ length: 103 }, (_, i) => makeBlock("action", "Original cue " + i))
  const head = await request<Project>(page, "save", { project: p })
  await open(page, head)
  const draft = structuredClone(head)
  draft.scenes[0].blocks.forEach((b, i) => {
    b.text = "Updated cue " + i + " " + "x".repeat(i * 3)
  })
  await file(page, "Station.json", JSON.stringify(draft))
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await expect(ui.locator(".cd-item")).toHaveCount(18)
  await ui.getByRole("button", { name: /19–36/ }).click()
  await expect(ui.locator(".cd-item").first()).toContainText("Updated cue 18")
  for (const width of [1280, 771, 390, 320]) {
    await page.setViewportSize({ width, height: 744 })
    const search = ui.locator(".cd-search")
    await search.locator("svg").click()
    await expect(search.locator("input")).toBeFocused()
    expect(
      await ui.evaluate((el) => {
        const box = (q: string) => el.querySelector(q)!.getBoundingClientRect()
        const icon = box(".cd-search svg"),
          field = box(".cd-search"),
          input = box(".cd-search input")
        const list = el.querySelector(".cd-results")!
        return {
          inset: icon.x - field.x,
          clear: input.x >= icon.right,
          full: Math.abs(box(".cd-item").width - list.clientWidth) < 4,
          overflow: list.scrollWidth - list.clientWidth,
        }
      }),
    ).toEqual({ inset: 10, clear: true, full: true, overflow: 0 })
  }
  await ui.getByRole("searchbox").fill("cue 102")
  await expect(ui.locator(".cd-item")).toHaveCount(1)
  await selectEdits(page).click()
  await review(page).click()
  await expect(dialog(page).locator(".cd-final ins")).toHaveText(draft.scenes[0].blocks[102].text)
  await button(dialog(page), "Cancel").click()
  await button(ui, "Close").click()
  await button(dialog(page), "Continue").click()
  await expect(ui).toHaveCount(0)
  expect(await get(page, head)).toEqual(head)
})

test("Compare draft rechecks a stale starting revision without uploading bundle media", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const head = await request<Project>(page, "save", { project: fixture() })
  await open(page, head)
  const incoming = structuredClone(head)
  const hash = "b".repeat(64)
  incoming.scenes[0].blocks[0].text = "The rain stops."
  incoming.assets = [{ id: "art", hash, mime: "image/png", name: "Station", description: "", bytes: 42 }]
  const sent: string[] = []
  page.on("request", (r) => {
    if (r.method() === "POST") sent.push(r.postData() ?? "")
  })
  await file(
    page,
    "Weather.plotema",
    JSON.stringify({ format: "plotema-1", project: incoming, media: { [hash]: "local-attachment" } }),
  )
  head.scenes[0].notes = "Moved indoors."
  await request(page, "save", { project: head })
  await button(dialog(page), "Compare").click()
  await expect(dialog(page)).toContainText("Check latest revision")
  await button(dialog(page), "Continue").click()
  await selectEdits(page).click()
  await review(page).click()
  await button(dialog(page), "Apply changes").click()
  await expect(desk(page)).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.scenes[0].blocks[0].text).toBe("The rain stops.")
  expect(saved.scenes[0].notes).toBe("Moved indoors.")
  expect(saved.assets ?? []).toHaveLength(0)
  expect(sent.join(" ")).not.toMatch(/putAsset|local-attachment/)
})
test("Compare draft accepts a pasted table with partial updates without deleting unlisted lines", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const head = await request<Project>(page, "save", { project: fixture() })
  await open(page, head)
  await button(dialog(page), "Paste table").click()
  await dialog(page)
    .getByRole("textbox")
    .fill(
      "Line ID\tScene\tSpeaker\tText\n" +
        head.scenes[0].blocks[1].id +
        "\tTerminal\tMira\tThe last bus is late.",
    )
  await button(dialog(page), "Map columns").click()
  const table = page.locator(".si-desk")
  await button(table, "Check script").click()
  await button(table, "Compare").click()
  await expect(selectEdits(page)).toHaveAccessibleName(/1$/)
  await selectEdits(page).click()
  await review(page).click()
  await button(dialog(page), "Apply changes").click()
  await expect(desk(page)).toHaveCount(0)
  const expected = structuredClone(head.scenes)
  expected[0].blocks[1].text = "The last bus is late."
  expect((await get(page, head)).scenes).toEqual(expected)
})

async function reviewAdditions(page: Page) {
  const original = fixture()
  const first = original.scenes[0]
  first.productionNumber = "4"
  original.scenes[1].productionNumber = "5"
  first.blocks[1].meta = {
    status: "final",
    voice: "recorded",
    translations: { fr: { status: "final", text: "Le dernier bus arrive à deux heures." } },
  }
  first.choices[0].once = true
  first.choices[0].translations = { fr: { status: "final", text: "Vérifier le trajet" } }
  const head = await request<Project>(page, "save", { project: original })
  await request(page, "storyTestSave", {
    id: head.id,
    revision: head.revision,
    name: "The night crossing",
    notes: "",
    route: {
      start: "",
      initial: [],
      initialValues: {},
      path: [first.choices[0].id, original.scenes[1].choices[0].id],
    },
  })
  const draft = structuredClone(head)
  draft.characters.push({ id: "guest", name: "Visitor", description: "Production notes", color: "#568cea" })
  draft.scenes[0].blocks.splice(
    1,
    0,
    makeBlock("action", "The clock stops."),
    makeBlock("dialogue", "Is the station closed?", "guest"),
    makeBlock("parenthetical", "quietly", "mira"),
  )
  const hall = makeScene("Ticket hall")
  hall.heading = "INT. TICKET HALL - NIGHT"
  hall.productionNumber = "4A"
  hall.blocks = [
    makeBlock("dialogue", "Can I get a ticket?", "guest"),
    makeBlock("dialogue", "The counter is open.", "sol"),
  ]
  hall.choices = [makeChoice(first.id, "Return to the platform")]
  draft.scenes.splice(1, 0, hall)
  draft.scenes[0].blocks.at(-1)!.text = "We have time."
  await open(page, head)
  await file(page, "Return.plotema", JSON.stringify({ format: "plotema-1", project: draft, media: {} }))
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await expect(ui).toBeVisible()
  return { head, hall, ui }
}
test("Compare draft places new dialogue and a scene on one path with an explicit cast and one undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, hall, ui } = await reviewAdditions(page)
  const popup = dialog(page)
  await ui.locator(".cd-item").filter({ hasText: "Is the station closed?" }).click()
  await button(ui, "Place passage").click()
  await expect(popup.locator(".da-line")).toHaveCount(3)
  await expect(popup.locator(".da-excerpt>small")).toHaveText([
    "Rain drums against the windows.",
    "The last bus is due at two.",
  ])
  await popup.getByLabel("Name · Visitor", { exact: true }).fill("Passenger")
  await button(popup, "Add to review").click()
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  await expect(popup.getByLabel("Name · Visitor", { exact: true })).toHaveValue("Passenger")
  const route = popup.getByRole("combobox", { name: "Playback route" })
  await route.fill("Check the route")
  await page.getByRole("option", { name: /Check the route/ }).click()
  await button(popup, "Add to review").click()
  await selectEdits(page).click()
  await review(page).click()
  await expect(popup.locator(".da-report .cd-totals b")).toHaveText(["5", "1", "1", "1"])
  await expect(popup.locator(".da-route")).toContainText("Ticket hall")
  await expect(popup.locator(".da-test")).toContainText("The night crossing")
  await expect(popup.locator(".cd-totals").first().locator("b")).toHaveText(["3", "3", "1", "1", "2"])
  expect(await get(page, head)).toEqual(head)
  await button(popup, "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.revision).toBe(2)
  expect(saved.characters).toHaveLength(3)
  const added = saved.characters[2]
  expect(added.name).toBe("Passenger")
  expect(added.description).toBe("")
  expect(saved.scenes.map((s) => s.id)).toEqual([
    head.scenes[0].id,
    hall.id,
    head.scenes[1].id,
    head.scenes[2].id,
  ])
  expect(saved.scenes[0].blocks[2].speaker).toBe(added.id)
  expect(saved.scenes[1].blocks[0].speaker).toBe(added.id)
  expect(saved.scenes[1].blocks[1].speaker).toBe("sol")
  expect(saved.scenes[0].blocks[4].meta?.voice).toBe("pickup")
  expect(saved.scenes[0].blocks[5].text).toBe("We have time.")
  expect(saved.scenes[0].choices[0]).toMatchObject({
    once: true,
    target: hall.id,
    translations: { fr: { status: "review" } },
  })
  expect(saved.scenes[0].choices[1]).toEqual(head.scenes[0].choices[1])
  expect(saved.scenes[1].choices).toHaveLength(1)
  expect(saved.scenes[1].choices[0].target).toBe(head.scenes[1].id)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await get(page, head)).scenes).toEqual(head.scenes)
  expect((await get(page, head)).characters).toEqual(head.characters)
})

test("Compare draft lets a writer extract a partial passage and reuse a cast member without importing a new scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, ui } = await reviewAdditions(page)
  const popup = dialog(page)
  await ui.locator(".cd-item").filter({ hasText: "The clock stops." }).click()
  await button(ui, "Place passage").click()
  const choose = async (label: string, text: string) => {
    await popup.getByRole("combobox", { name: label, exact: true }).fill(text)
    await page.getByRole("option").filter({ hasText: text }).first().click()
  }
  await choose("First line", "Is the station closed?")
  await choose("Last line", "Is the station closed?")
  await choose("Destination scene", "Bridge")
  await choose("Speaker · Visitor", "Sol")
  await expect(popup.locator(".da-line")).toHaveCount(1)
  await expect(popup.locator(".da-line span")).toHaveText("Sol")
  await expect(popup.locator(".da-excerpt>small")).toHaveText(["Midnight."])
  await button(popup, "Add to review").click()
  await expect(ui.locator(".cd-item-meta svg")).toHaveCount(1)
  await review(page).click()
  await expect(popup.locator(".da-report .cd-totals b")).toHaveText(["1", "0", "0", "0"])
  await button(popup, "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.characters).toEqual(head.characters)
  expect(saved.scenes.slice(0, 2)).toEqual(head.scenes.slice(0, 2))
  expect(saved.scenes[2].blocks[1]).toMatchObject({ speaker: "sol", text: "Is the station closed?" })
  expect(saved.scenes[2].blocks).toHaveLength(2)
})

test("Compare draft keeps scene numbers unique and can remove a queued scene on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, ui } = await reviewAdditions(page)
  await page.setViewportSize({ width: 320, height: 744 })
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  const popup = dialog(page)
  const number = popup.getByLabel("Scene number", { exact: true })
  await number.fill("5")
  await expect(button(popup, "Add to review")).toBeDisabled()
  await number.fill("4B")
  await popup.getByLabel("Name · Visitor", { exact: true }).fill("MIRA")
  await expect(button(popup, "Add to review")).toBeDisabled()
  await popup.getByLabel("Name · Visitor", { exact: true }).fill("Passenger")
  await button(popup, "Add to review").click()
  await expect(ui.locator(".da-context")).toContainText("#4B")
  await expect(ui.locator(".da-context")).toContainText("Leave unconnected")
  await button(ui, "Review placement").click()
  await expect(popup.getByLabel("Scene number", { exact: true })).toHaveValue("4B")
  await button(popup, "Remove").click()
  await expect(review(page)).toBeDisabled()
  await button(ui, "Close").click()
  expect(await get(page, head)).toEqual(head)
})

test("Compare draft rechecks the test suite before rerouting without losing placement decisions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, hall, ui } = await reviewAdditions(page)
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  const popup = dialog(page)
  await popup.getByRole("combobox", { name: "Playback route" }).fill("Check the route")
  await page.getByRole("option", { name: /Check the route/ }).click()
  await button(popup, "Add to review").click()
  await review(page).click()
  await expect(popup.locator(".da-test")).toHaveCount(1)
  await request(page, "storyTestSave", {
    id: head.id,
    revision: head.revision,
    name: "Return at dawn",
    notes: "",
    route: {
      start: "",
      initial: [],
      initialValues: {},
      path: [head.scenes[0].choices[0].id, head.scenes[1].choices[1].id, head.scenes[0].choices[1].id],
    },
  })
  await button(popup, "Apply changes").click()
  await button(ui, "Check latest revision").click()
  await button(popup, "Continue").click()
  await review(page).click()
  await expect(popup.locator(".da-test")).toHaveCount(2)
  expect(await get(page, head)).toEqual(head)
  await button(popup, "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.scenes[0].choices[0].target).toBe(hall.id)
  expect(saved.scenes[0].blocks).toEqual(head.scenes[0].blocks)
})

async function library(page: Page) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Compare draft", exact: true }).click()
  await button(dialog(page), "Saved comparisons").click()
  await expect(dialog(page).locator(".ds-reviews")).toBeVisible()
}
async function storeReview(page: Page, name: string) {
  await button(desk(page), "Save comparison").click()
  await dialog(page).getByLabel("Name", { exact: true }).fill(name)
  await dialog(page).getByLabel("Notes", { exact: true }).fill("Check the train before recording.")
  await button(dialog(page), "Save").click()
  await expect(desk(page).locator(".cd-top strong")).toHaveText(name)
}
test("Compare draft hands over cast, route, note and custom wording to another editor", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const { head, hall, ui } = await reviewAdditions(page)
  await request(page, "updateProjectAccess", {
    id: head.id,
    version: 1,
    owner: users.editor.username,
    members: [{ username: users.successor.username, access: "editor" }],
  })
  const popup = dialog(page)
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  await popup.getByLabel("Name · Visitor", { exact: true }).fill("Passenger")
  await popup.getByRole("combobox", { name: "Playback route" }).fill("Check the route")
  await page.getByRole("option", { name: /Check the route/ }).click()
  await button(popup, "Add to review").click()
  await ui.locator(".cd-item").filter({ hasText: "We have time." }).click()
  await button(ui, "Custom wording").click()
  await popup.getByRole("textbox").fill("We still have a minute.")
  await button(popup, "Save").click()
  await storeReview(page, "Terminal changes")
  await button(ui, "Close").click()
  await expect(ui).toHaveCount(0)
  expect(await get(page, head)).toEqual(head)
  const other = await browser.newPage()
  try {
    await signIn(other, "successor")
    await button(other, head.title).click()
    await library(other)
    const list = dialog(other)
    await expect(list.locator(".ds-review")).toContainText(users.editor.displayName)
    await expect(list.locator(".ds-review")).toContainText("Check the train before recording.")
    await list.getByRole("searchbox").fill("nothing here")
    await expect(list.locator(".ds-review")).toHaveCount(0)
    await list.getByRole("searchbox").fill("train")
    await button(list, "Open").click()
    await expect(desk(other).locator(".cd-item[aria-current]")).toContainText("We still have a minute.")
    await expect(desk(other).locator(".cd-version.incoming")).toContainText("We have time.")
    await expect(review(other)).toHaveAccessibleName(/2$/)
    await review(other).click()
    await expect(list.locator(".da-route")).toContainText("Ticket hall")
    await expect(list.locator(".da-test")).toContainText("The night crossing")
    await expect(list.locator(".cd-final")).toContainText("We still have a minute.")
    await button(list, "Apply changes").click()
    await expect(desk(other)).toHaveCount(0)
    const saved = await get(page, head)
    expect(saved.revision).toBe(2)
    expect(saved.characters[2].name).toBe("Passenger")
    expect(saved.scenes[1].blocks[0].speaker).toEqual(saved.characters[2].id)
    expect(saved.scenes[0].choices[0].target).toBe(hall.id)
    expect(saved.scenes[0].blocks[2].text).toBe("We still have a minute.")
  } finally {
    await other.close()
  }
})

test("Compare draft recovers unchanged decisions and asks again for changed lines and placements", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, ui } = await reviewAdditions(page)
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  await button(dialog(page), "Add to review").click()
  await selectEdits(page).click()
  await storeReview(page, "New scene")
  await button(ui, "Close").click()
  const next = structuredClone(head)
  next.scenes[0].blocks[0].text = "A siren sounds."
  await request(page, "save", { project: next })
  await library(page)
  await button(dialog(page), "Open").click()
  await expect(ui.locator(".ds-transfer")).toContainText("Selections to revisit 1")
  await ui.locator(".cd-search input").fill("unrelated")
  await button(ui, "Go to · 1/1").click()
  await expect(ui.locator(".cd-item[aria-current]")).toContainText("Can I get a ticket?")
  await expect(button(ui, "Close")).toHaveCount(1)
  await button(ui, "Hide").click()
  await expect(ui.locator(".ds-transfer")).toHaveCount(0)
  await expect(review(page)).toHaveAccessibleName(/1$/)
  await review(page).click()
  await expect(dialog(page).locator(".cd-final")).toContainText("We have time.")
  await expect(dialog(page).locator(".da-report")).toHaveCount(0)
  await button(dialog(page), "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const saved = await get(page, head)
  expect(saved.scenes[0].blocks[0].text).toBe("A siren sounds.")
  expect(saved.scenes[0].blocks[2].text).toBe("We have time.")
  expect(saved.scenes).toHaveLength(3)
})

test("Compare draft preserves both versions after a concurrent edit and supports targeted deletion", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head } = await setup(page)
  await selectEdits(page).click()
  await storeReview(page, "First pass")
  const id = head.id
  const [row] = await request<{ version: number; key: string }[]>(page, "draftReviewList", { id })
  const reference = { key: row.key, version: row.version }
  const content = await request(page, "draftReviewGet", { id, review: reference })
  await review(page).click()
  await request(page, "draftReviewSave", {
    id,
    review: reference,
    content,
    name: "Newer pass",
    notes: "Keep this.",
  })
  await button(dialog(page), "Apply changes").click()
  await expect(desk(page).getByRole("alert")).toContainText("comparison changed")
  await button(desk(page), "Save comparison").click()
  await dialog(page).getByLabel("Name", { exact: true }).fill("Alternate ending")
  await button(dialog(page), "Save a copy").click()
  await expect(desk(page).locator(".cd-top strong")).toHaveText("Alternate ending")
  await button(desk(page), "Close").click()
  await library(page)
  await expect(dialog(page).locator(".ds-review")).toHaveCount(2)
  await button(dialog(page), "Delete · Alternate ending").click()
  await button(dialog(page), "Delete").click()
  await expect(dialog(page).locator(".ds-review")).toHaveCount(1)
  await expect(dialog(page).locator(".ds-review")).toContainText("Newer pass")
  expect(await get(page, head)).toEqual(head)
})

test("Compare draft saves on exit and reopens the same page of results at 320 pixels", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = makeProject("Station", "Station")
  p.scenes[0].blocks = Array.from({ length: 107 }, (_, i) => makeBlock("action", "Draft cue " + i))
  const head = await request<Project>(page, "save", { project: p })
  const draft = structuredClone(head)
  draft.scenes[0].blocks.forEach((b, i) => (b.text = "New cue " + i))
  await open(page, head)
  await file(page, "Station.json", JSON.stringify(draft))
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await ui.locator(".cd-search input").fill("New cue 106")
  await ui.locator(".cd-item").click()
  await button(ui, "Use incoming").click()
  await button(ui, "Close").click()
  await button(dialog(page), "Save").click()
  await dialog(page).getByLabel("Name", { exact: true }).fill("Morning ".repeat(10).trim())
  await button(dialog(page), "Save").click()
  await expect(ui).toHaveCount(0)
  await page.setViewportSize({ width: 1140, height: 800 })
  await library(page)
  await page.setViewportSize({ width: 320, height: 700 })
  await expect(dialog(page).locator(".ds-review")).toBeVisible()
  expect(
    await dialog(page)
      .locator(".ds-review")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true)
  await button(dialog(page), "Open").click()
  await expect(ui.locator(".cd-item[aria-current]")).toContainText("New cue 106")
  expect(await ui.locator(".cd-top").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(review(page)).toHaveAccessibleName(/1$/)
  await button(ui, "Close").click()
  await expect(ui).toHaveCount(0)
})

test("Compare draft carries a saved review through growth, lost acknowledgement, undo and compaction", async ({
  page, browser, browserName, signIn,
}) => {
  await signIn(page, "editor")
  const { head, hall, ui } = await reviewAdditions(page)
  const { id, title } = head
  await ui.locator(".cd-item").filter({ hasText: "Can I get a ticket?" }).click()
  await button(ui, "Place passage").click()
  await dialog(page).getByLabel("Name · Visitor", { exact: true }).fill("Passenger")
  await dialog(page).getByRole("combobox", { name: "Playback route" }).fill("Check the route")
  await page.getByRole("option", { name: /Check the route/ }).click()
  await button(dialog(page), "Add to review").click()
  await ui.locator(".cd-item").filter({ hasText: "We have time." }).click()
  await button(ui, "Custom wording").click()
  await dialog(page).getByRole("textbox").fill("We still have a minute.")
  await button(dialog(page), "Save").click()
  await storeReview(page, "Late arrivals")
  await button(ui, "Close").click()
  await expect(ui).toHaveCount(0)

  const project = structuredClone(head)
  project.outline = project.scenes.map(({ id }) => ({ type: "scene", id }))
  const notes = growCastProject(project)
  await request(page, "expandScript", { id, revision: 1, project })
  const reader = await browser.newPage({ viewport: { width: 1360, height: 822 } })
  try {
    await signIn(reader, "editor")
    await button(reader, title).click()
    const actions: string[] = [], receipts: string[] = [], offsets: number[] = []
    await reader.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      actions.push(action)
      if (action === "draftSource" && !payload.sourceRevision) offsets.push(payload.offset)
      if (action === "draftApply") {
        receipts.push(payload.requestId)
        if (receipts.length === 1) {
          expect((await route.fetch()).status()).toBe(200)
          return route.abort("failed")
        }
      }
      await route.continue()
    })
    await button(reader.locator(".pg-head"), "Compare draft").click()
    await button(dialog(reader), "Saved comparisons").click()
    await button(dialog(reader), "Open").click()
    const work = desk(reader)
    await expect(work.locator(".ds-transfer")).toContainText("Selections to revisit 0")
    await expect(work.locator(".cd-item[aria-current]")).toContainText("We still have a minute.")
    expect(offsets).toEqual([0, 128, 256, 384, 512])
    await expect(review(reader)).toHaveAccessibleName(/2$/)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await reader.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-review.png", animations: "disabled"})
    await storeReview(reader, "Late arrivals")
    await review(reader).click()
    await expect(dialog(reader).locator(".da-test")).toHaveCount(1)
    await expect(dialog(reader).locator(".cd-final")).toContainText("We still have a minute.")
    await button(dialog(reader), "Apply changes").click()
    const bar = reader.locator(".pg-wording")
    await expect(bar).toContainText("Compare draft")
    expect(receipts).toHaveLength(2)
    expect(receipts[0]).toBeTruthy()
    expect(receipts[1]).toBe(receipts[0])
    await button(bar, "Undo").click()
    await button(bar, "Redo").click()
    await expect(button(bar, "Undo")).toBeEnabled()
    for (const action of ["get", "save", "compactScript", "copyScript"])
      expect(actions).not.toContain(action)
  } finally {
    await reader.close()
  }
  await request(page, "saveScriptCards", { id, revision: 5, notes })
  const saved = await request<Project>(page, "compactScript", { id, revision: 6 })
  expect(saved.revision).toBe(7)
  expect(saved.id).toBe(id)
  expect(saved.scenes[0].blocks[2].text).toBe("We still have a minute.")
  expect(saved.scenes[0].blocks[1]).toEqual(head.scenes[0].blocks[1])
  expect(saved.scenes[0].choices[0].translations?.fr.status).toBe("review")
  expect(saved.scenes[0].choices[0].target).toBe(hall.id)
  expect(saved.scenes[1].blocks[0].speaker).toBe(saved.characters[2].id)
  expect(saved.characters[2].name).toBe("Passenger")
  // The comparison now references the oversized paged revision. The open
  // Full editor must recover its text without loading that entire snapshot.
  await library(page)
  await button(dialog(page), "Open").click()
  await expect(ui.locator(".ds-transfer")).toContainText("Selections to revisit 2")
  await expect(ui.locator(".ds-transfer")).toContainText("#2 → #7")
})

test("Compare draft starts in a paged script and protects a partial return on close", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const head = await request<Project>(page, "save", { project: fixture() })
  const { id, title } = head
  const project = structuredClone(head)
  project.outline = project.scenes.map(({ id }) => ({ type: "scene", id }))
  const notes = growCastProject(project)
  await request(page, "expandScript", { id, revision: 1, project })
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  await button(page.locator(".pg-head"), "Compare draft").click()
  await dialog(page).getByRole("combobox").fill("#2")
  await page.getByRole("option", { name: /#2/ }).click()
  await button(dialog(page), "Continue").click()
  const changed = structuredClone(head)
  changed.scenes[1].blocks[0].text = "The signals are dark."
  await file(page, "Stations.json", JSON.stringify(changed))
  await button(dialog(page), "Compare").click()
  const ui = desk(page)
  await expect(ui).toBeVisible()
  await page.setViewportSize({ width: 900, height: 660 })
  await ui.locator(".cd-search input").fill("signals")
  await ui.locator(".cd-item").click()
  await button(ui, "Use incoming").click()
  await expect(review(page)).toHaveAccessibleName(/1$/)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-partial.png", animations: "disabled"})
  await button(ui, "Close").click()
  await expect(button(dialog(page), "Save")).toBeVisible()
  await page.keyboard.press("Escape")
  await review(page).click()
  await expect(dialog(page).locator(".cd-final ins")).toHaveText("The signals are dark.")
  await button(dialog(page), "Apply changes").click()
  await expect(page.locator(".pg-wording")).toContainText("Compare draft")
  await request(page, "saveScriptCards", { id, revision: 3, notes })
  const result = await request<Project>(page, "compactScript", { id, revision: 4 })
  expect(result.scenes).toHaveLength(519)
  expect(result.scenes.slice(0, 3)).toEqual(changed.scenes)
  expect(result.scenes.at(-1)?.blocks).toEqual(project.scenes.at(-1)?.blocks)
})
