import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"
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
  await button(ui, "Earlier wording").click()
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
