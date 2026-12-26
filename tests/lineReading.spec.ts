import { expect, type Locator, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject, makeScene, makeChoice, makeBlock, type Project } from "../src/model"
import { blankEntry } from "../src/worldModel"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

const script = (p: Page) => p.locator(".script-pane")
const dialog = (p: Page) => p.getByRole("dialog").last()
const bar = (p: Page) => p.locator(".flow-bar")
const fact = "The boat has left"
const line = "Why are we waiting here?"
const person = "Speaker · Finn Day"
const player = (p: Page) => p.locator(".player")

function makeStory() {
  const p = makeProject("The landing", "Pier")
  const [pier] = p.scenes
  const ferry = makeScene("Ferry")
  const wait = makeScene("Shelter")
  p.scenes.push(ferry, wait)
  pier.blocks[0].text = "Fog rolls in."
  pier.choices = [
    { ...makeChoice(ferry.id, "Visit the ferry", "seen"), id: "see" },
    { ...makeChoice(wait.id, "Stay ashore"), id: "stay" },
  ]
  ferry.blocks = [
    { ...makeBlock("dialogue", "We missed the last boat.", "lou"), id: "warn", meta: { listener: "finn" } },
  ]
  ferry.choices = [{ ...makeChoice(wait.id, "Find shelter", "", "seen"), id: "enter" }]
  wait.blocks = [
    { ...makeBlock("dialogue", line, "finn"), id: "question", meta: { listener: "lou" } },
    { ...makeBlock("action", "Finn reads the note."), id: "note" },
  ]
  wait.choices = [{ ...makeChoice(wait.id, "Wait another hour"), id: "wait" }]
  p.characters = [
    { id: "finn", name: "Finn Day", color: "#705f76", description: "" },
    { id: "lou", name: "Lou Shore", color: "#717591", description: "" },
  ]
  p.facts = [
    {
      id: "departure",
      title: fact,
      initial: ["lou"],
      notes: "",
      events: [
        { id: "heard", kind: "tell", blockId: "warn", characterId: "lou", recipientId: "finn" },
        { id: "ask", kind: "unaware", blockId: "question", characterId: "finn" },
        { id: "read", kind: "learn", blockId: "note", characterId: "finn" },
      ],
    },
    { id: "code", title: "The gate code", initial: ["finn"], notes: "", events: [] },
  ]
  p.world = {
    templates: [{ id: "prop", name: "Props", fields: [], color: "#467799" }],
    entries: [blankEntry("notice", "prop", "Notice")],
  }
  p.worldTracks = [
    {
      id: "fold",
      entryId: "notice",
      title: "Condition",
      notes: "",
      initial: "folded",
      states: [
        { id: "folded", label: "Folded" },
        { id: "open", label: "Opened" },
      ],
      events: [
        { id: "unfold", blockId: "warn", next: "open", note: "" },
        { id: "test", blockId: "question", expected: "open", note: "" },
        { id: "reveal", blockId: "note", next: "open", note: "" },
      ],
    },
  ]
  return p
}

async function call(page: Page, action: string, payload: object): Promise<Project> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function start(page: Page, choices: string[], testRoute = false) {
  const story = makeStory()
  const saved = await call(page, "save", { project: story })
  if (testRoute)
    await call(page, "storyTestSave", {
      id: saved.id,
      revision: saved.revision,
      name: "A different start",
      notes: "",
      route: { start: saved.scenes[1].id, initial: ["seen"], initialValues: {}, path: ["enter"] },
    })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Pier")
  if (testRoute) {
    await page.getByRole("tab", { name: "Story tests", exact: true }).click()
    await button(page.locator(".qt-heading"), "Edit path in script").click()
    await expect(bar(page).locator(".flow-index")).toHaveText("1 / 2")
    await page.locator("#b-warn").press("Alt+PageDown")
  } else {
    await button(page, "Play").click()
    for (const choice of choices) await button(player(page), choice).click()
    await button(player(page), "Edit path in script").click()
  }
  await expect(bar(page).locator(".flow-index")).toHaveText(choices.length + 1 + " / " + (choices.length + 1))
  await page.locator("#b-question").click()
  return async () => expect(await call(page, "get", { id: saved.id })).toEqual(saved)
}
async function inspect(page: Page, knowledge = true) {
  await button(script(page), knowledge ? "Knowledge at this line" : "World at this line").click()
  const sheet = dialog(page)
  await expect(button(sheet, "Current path")).toHaveAttribute("aria-pressed", "true")
  return sheet
}
async function fit(area: Locator) {
  await expect
    .poll(() =>
      area.evaluate((el) =>
        Math.max(
          ...[
            el,
            ...el.querySelectorAll(
              ".lr-choices,.lr-context,.lr-person,.lr-columns,.lr-column,.kn-ledger-top,.kn-record,.wct-line-head,article,.modal__body",
            ),
          ].map((e) => e.scrollWidth - e.clientWidth),
        ),
      ),
    )
    .toBeLessThanOrEqual(1)
}

test("a skipped disclosure and prop change stay out of the draft until the writer compares the outline", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await start(page, ["Stay ashore"])
  const sheet = await inspect(page)
  await button(sheet, person).click()
  const row = sheet.locator(".kn-record").filter({ hasText: fact })
  await expect(row.locator(".kn-pair").first()).toContainText("Not known")
  await expect(row.locator(".kn-happened .kn-ok")).toHaveCount(1)
  await button(sheet, "Known before this line").click()
  await expect(row).toHaveCount(0)
  await expect(sheet.locator(".kn-record")).toContainText("The gate code")
  await button(sheet, "Unknown before this line").click()
  await expect(row).toBeVisible()
  await button(sheet, "All facts").click()
  await button(sheet, "Compare").click()
  await expect(row.locator(".lr-different")).toBeVisible()
  await expect(row.locator('[data-reading="outline"] .lr-origin')).toContainText("We missed the last boat.")
  await expect(row.locator(".kn-happened .kn-alert")).toHaveCount(1)
  await sheet.getByRole("checkbox", { name: "Differences only" }).press("Space")
  await expect(sheet.locator(".kn-record")).toHaveCount(1)
  await page.setViewportSize({ width: 320, height: 710 })
  await fit(sheet)
  await page.setViewportSize({ width: 1400, height: 900 })
  await button(sheet, "Script order").click()
  await expect(row.locator(".kn-pair")).toContainText("Before this lineKnown")
  await button(sheet, "Close").click()
  const world = await inspect(page, false)
  await expect(world.locator(".wct-compare strong")).toHaveText(["Folded", "Folded"])
  await button(world, "Compare").click()
  await expect(world.locator(".wct-compare strong")).toHaveText(["Folded", "Folded", "Opened", "Opened"])
  await expect(world.locator(".wct-inspection[data-warn=true]")).toHaveCount(1)
  await expect(world.getByRole("button", { name: /^Edit event/ })).toHaveCount(1)
  await page.setViewportSize({ width: 320, height: 710 })
  await fit(world)
  await page.setViewportSize({ width: 1450, height: 940 })
  await world.getByRole("button", { name: /^Open alongside · Last change/ }).click()
  const reference = page.getByRole("complementary", { name: "References" })
  await expect(reference).toBeVisible()
  await expect(reference).toContainText("We missed the last boat.")
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 2")
  await expect(page.locator("#b-question")).toHaveValue(line)
  await unchanged()
})

test("successive visits keep distinct knowledge and state and source links go to the right occurrence", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await start(page, ["Stay ashore", "Wait another hour", "Wait another hour"])
  const sheet = await inspect(page)
  await button(sheet, person).click()
  const row = sheet.locator(".kn-record").filter({ hasText: fact })
  await expect(row.locator(".lr-origin")).toContainText("Visit 2")
  await button(sheet, "Previous visit to this scene").click()
  await button(sheet, "Previous visit to this scene").click()
  await expect(row.locator(".kn-pair")).toContainText("Not known")
  await expect(row.locator(".lr-origin")).toHaveCount(0)
  await button(sheet, "Next visit to this scene").click()
  await expect(row.locator(".lr-origin")).toContainText("Finn reads the note.")
  await expect(bar(page).locator(".flow-index")).toHaveText("4 / 4")
  await row.locator("button.lr-origin").click()
  await expect(page.locator("#b-note")).toBeFocused()
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 4")
  await page.locator("#b-question").click()
  const world = await inspect(page, false)
  await expect(world.locator(".wct-compare strong")).toHaveText(["Folded", "Folded"])
  await button(world, "Next visit to this scene").click()
  await expect(world.locator(".wct-compare strong")).toHaveText(["Opened", "Opened"])
  await button(world, "Show in script").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("3 / 4")
  await expect(page.locator("#b-question")).toBeFocused()
  await inspect(page, false)
  await world.locator("button.lr-origin").click()
  await expect(bar(page).locator(".flow-index")).toHaveText("2 / 4")
  await expect(page.locator("#b-note")).toBeFocused()
  await unchanged()
})

test("a custom start and initial flags follow the saved test when locating the source", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await start(page, ["Find shelter"], true)
  const sheet = await inspect(page)
  await button(sheet, "Listener · Lou Shore").click()
  const row = sheet.locator(".kn-record").filter({ hasText: fact })
  await expect(row.locator(".lr-initial")).toContainText("At the start")
  const picker = sheet.getByRole("combobox", { name: "Whose knowledge" })
  await picker.click()
  await picker.press("ControlOrMeta+a")
  await page.keyboard.insertText("Finn")
  await page.getByRole("option", { name: /^Finn Day/ }).click()
  await expect(row.locator(".lr-origin")).toContainText("Visit 1")
  await row.locator("button.lr-origin").click()
  await expect(page.locator("#b-warn")).toBeFocused()
  await expect(bar(page)).toContainText("A different start")
  await unchanged()
})

test("a broken decision cannot silently replace the route with script order in either inspector", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await start(page, ["Stay ashore"])
  await button(bar(page), "Script path").click()
  await button(dialog(page), "01 · Pier").click()
  await button(dialog(page), "Edit choice · Stay ashore").click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await edit.getByLabel("Requires", { exact: true }).fill("never")
  await button(edit, "Save").click()
  await expect(bar(page)).toContainText("Choice locked")
  await button(bar(page), "Script path").click()
  await button(dialog(page), "02 · Shelter").click()
  await button(dialog(page), "Edit this scene").click()
  await page.locator("#b-question").click()
  const requests: string[] = []
  page.on("request", (r) => {
    if (
      r.url().endsWith("/api/call") &&
      ["knowledgeAt", "worldContinuityAt"].includes(r.postDataJSON()?.action)
    )
      requests.push(r.postDataJSON().payload.mode)
  })
  for (const knowledge of [true, false]) {
    const sheet = await inspect(page, knowledge)
    await expect(sheet.getByRole("alert")).toContainText("Outside the playable path")
    await expect(sheet.locator(".wct-compare,.kn-pair")).toHaveCount(0)
    await expect(button(sheet, "Compare")).toBeDisabled()
    if (knowledge) await button(sheet, "Close").click()
  }
  expect(requests).toEqual([])
  await button(dialog(page), "Last playable step").click()
  await expect(dialog(page).getByRole("alert")).toContainText("Choice locked")
})

test("recording a disclosure updates both readings and undo restores the original knowledge", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await start(page, ["Stay ashore"])
  const sheet = await inspect(page)
  await button(sheet, person).click()
  const row = sheet.locator(".kn-record").filter({ hasText: fact })
  await expect(row.locator(".kn-pair>div").last()).toHaveText("After this lineNot known")
  await button(sheet, "Compare").click()
  await button(row, "Add event here · " + fact).click()
  await button(dialog(page), "Save").click()
  await expect(row.locator(".kn-pair>div")).toHaveText([
    "Before this lineNot known",
    "After this lineKnown",
    "Before this lineKnown",
    "After this lineKnown",
  ])
  await button(sheet, "Close").click()
  await page.keyboard.press("Control+z")
  await inspect(page)
  await button(sheet, person).click()
  await expect(row.locator(".kn-pair>div").last()).toHaveText("After this lineNot known")
  await expect(row.locator(".kn-happened")).toHaveCount(1)
})

test("playback compares the active visit without exposing draft editing actions", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const unchanged = await start(page, ["Stay ashore"])
  await button(bar(page), "Play to here").click()
  for (const action of ["Inspect knowledge", "Inspect world"]) {
    await button(player(page), action).click()
    const sheet = dialog(page)
    if (action === "Inspect knowledge") await button(sheet, person).click()
    await button(sheet, "Compare").click()
    await expect(sheet.locator(".lr-different").first()).toBeVisible()
    await expect(sheet.locator(".lr-column[data-reading=outline] .lr-origin").first()).toContainText(
      "We missed the last boat.",
    )
    await expect(
      sheet.getByRole("button", { name: /^(Add event|Edit event|New fact|Show in script|Open alongside)/ }),
    ).toHaveCount(0)
    await button(sheet, "Close").click()
  }
  await unchanged()
})

test.describe("paged line reading", () => {
  const name = "Wait until morning"
  const note = "Finn reads the note."
  const next = "Next visit to this scene"

  async function enter(page: Page, action: string, redirect = false) {
    const project = makeStory()
    const { id, revision } = await call(page, "createPagedScript", { project })
    await call(page, "storyTestSave", {
      id,
      revision,
      name,
      notes: "",
      route: { start: "", initial: [], initialValues: {}, path: ["stay", "wait", "wait"] },
    })
    if (redirect) {
      const shelter = project.scenes[2]
      const { id: choiceId, ...fields } = shelter.choices[0]
      await call(page, "saveScriptChoice", {
        id,
        revision,
        sceneId: shelter.id,
        position: 2,
        change: {
          kind: "update",
          id: choiceId,
          index: 0,
          fields: { ...fields, target: project.scenes[0].id },
        },
      })
    }
    await button(page, "Refresh projects").click()
    await button(page, project.title).click()
    await page
      .locator(".pg-list")
      .getByRole("option", { name: /Shelter/ })
      .click()
    const chapter = page.locator(".read-chapter")
    await expect(chapter).toContainText(line)
    await button(chapter, "Edit paragraph · 1").click()
    await button(page.locator(".pg-rewrite"), action).click()
    return pickRoute(page)
  }

  async function pickRoute(page: Page) {
    const sheet = dialog(page)
    await sheet.getByRole("button", { name: /Story tests/ }).click()
    await page.getByRole("option", { name, exact: true }).click()
    await expect(button(sheet, "Current path")).toHaveAttribute("aria-pressed", "true")
    return sheet
  }

  async function followNote(page: Page, area: Locator) {
    const source = area.locator('[data-reading="path"] button.lr-origin')
    await expect(source).toHaveAccessibleName(/^Show in script · /)
    await expect(source).toContainText("Visit 2")
    await expect(source).toContainText(note)
    await source.click()
    await expect(page.locator(".pg-scroll [data-current-line]")).toContainText(note)
  }

  test("recomputes Finn's knowledge after an edit and undo, then follows the earlier visit", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const sheet = await enter(page, "Inspect knowledge")
    await button(sheet, person).click()
    const row = sheet.locator(".kn-record").filter({ hasText: fact })
    const pair = row.locator('[data-reading="path"] .kn-pair > div')
    const unknown = ["Before this lineNot known", "After this lineNot known"]
    await expect(pair).toHaveText(unknown)
    await button(sheet, "Compare").click()
    await expect(row.locator('[data-reading="outline"] .lr-origin')).toContainText("We missed the last boat.")
    await button(row, "Add event here · " + fact).click()
    await button(dialog(page), "Save").click()
    await expect(pair).toHaveText(["Before this lineNot known", "After this lineKnown"])
    await button(sheet, "Close").click()
    const header = page.locator(".script-world header").first()
    await button(header, "Undo").click()
    await button(header, "Inspect knowledge").click()
    await pickRoute(page)
    await button(sheet, person).click()
    await expect(pair).toHaveText(unknown)
    await button(sheet, next).click()
    await expect(pair).toHaveText(["Before this lineKnown", "After this lineKnown"])
    await followNote(page, row)
  })

  test("distinguishes the folded notice from its state on the second visit", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const sheet = await enter(page, "Inspect world")
    await button(sheet, "Compare").click()
    await expect(sheet.locator(".wct-compare strong")).toHaveText(["Folded", "Folded", "Opened", "Opened"])
    await expect(sheet.locator('[data-reading="outline"] .lr-origin')).toContainText(
      "We missed the last boat.",
    )
    await button(sheet, next).click()
    await expect(sheet.locator('[data-reading="path"] .wct-compare strong')).toHaveText(["Opened", "Opened"])
    await followNote(page, sheet)
    await button(page.locator(".read-chapter"), "Edit paragraph · 2").click()
    await button(page.locator(".pg-rewrite"), "Inspect world").click()
    await expect(sheet.locator(".lr-visit strong")).toHaveText("Visit 2 / 4")
    await expect(sheet.locator('[data-reading="path"] .wct-compare strong')).toHaveText(["Folded", "Opened"])
  })

  test("keeps only the verified Shelter visit after redirecting the loop", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const sheet = await enter(page, "Inspect world", true)
    const warning = sheet.getByRole("alert").filter({ hasText: "Verified visits only" })
    await expect(warning).toContainText("2 / 4")
    await expect(sheet.locator(".wct-compare strong")).toHaveText(["Folded", "Folded"])
    await expect(button(sheet, next)).toHaveCount(0)
  })
})
