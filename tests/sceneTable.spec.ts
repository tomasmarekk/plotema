import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), res.ok() ? action : await res.text()).toBe(200)
  return res.json()
}
function plan(n = 52) {
  const p = makeProject("Night Service", "")
  p.characters = [
    { id: "amy", name: "June Chen", description: "", color: "#9ab9fc" },
    { id: "jo", name: "Oren Drake", description: "", color: "#f0b68a" },
  ]
  p.locations = ["Station hall", "West platform", "Carriage 8", "Control room"].map((name, i) => ({
    id: "l" + i,
    name,
    description: "",
  }))
  const titles = [
    "Last departure",
    "Missing luggage",
    "The call",
    "Out of service",
    "The ledger",
    "Winter timetable",
    "Empty seats",
    "The inspection",
    "Five minutes",
    "The signal",
    "Last stop",
    "A seat for two",
  ]
  const notes = [
    "June clocks in for her last shift.",
    "Oren misses the train by one minute.",
    "A passenger calls from an empty car.",
    "June turns off the lights.",
    "The last signature is her own.",
    "They find a second departure time.",
    "The guard vanishes.",
    "Oren opens a locked case.",
    "June makes a deal.",
    "The signal changes.",
    "The train runs out of track.",
    "A familiar face boards the train.",
  ]
  p.scenes = Array.from({ length: n }, (_, i) => ({
    ...makeScene(titles[i] ?? "Return " + (i + 1)),
    id: "s" + i,
    status: i < 2 ? ("final" as const) : i < 5 ? ("review" as const) : ("draft" as const),
    synopsis: notes[i] ?? "",
    heading: (i % 4 === 1 ? "EXT. " : "INT. ") + p.locations![i % 4].name.toUpperCase() + " - NIGHT",
    locationId: "l" + (i % 4),
    notes: i === 0 ? "Keep the bell" : "",
    castIds: i % 3 === 2 ? ["amy", "jo"] : [i % 2 === 0 ? "amy" : "jo"],
  }))
  p.scenes[0].choices = [{ id: "c1", target: "s1", effect: "", condition: "", label: "Open the doors" }]
  p.scenes[1].blocks = [makeBlock("dialogue", "Wait for me.", "jo")]
  const nodes = p.scenes.map((s) => ({ type: "scene" as const, id: s.id }))
  p.outline = [
    { id: "a", type: "group", title: "Act I", kind: "act", summary: "", children: nodes.slice(0, 8) },
    { id: "b", type: "group", title: "Act II", kind: "act", summary: "", children: nodes.slice(8) },
  ]
  return p
}

async function table(page: Page, p = plan()) {
  const saved = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.getByRole("tab", { name: "Structure", exact: true }).click()
  await button(page, "Scene table").click()
  await expect(page.locator(".sct-grid")).toBeVisible()
  return saved
}

const cell = (page: Page, name: string) => button(page, name)
const field = (page: Page) => page.getByLabel("Edit cell", { exact: true })
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true })
async function saved(page: Page, p: Project) {
  await page.keyboard.press("Control+s")
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible()
  return request(page, "get", { id: p.id })
}
async function chooseGroup(page: Page, name: string) {
  const combo = page.getByRole("combobox", { name: "Group", exact: true })
  await combo.click()
  await combo.press("ControlOrMeta+a")
  await combo.pressSequentially(name)
  await expect(combo).toHaveValue(name)
  await page.getByRole("option", { name, exact: true }).click()
}
test("move between cells, cancel invalid input and keep the right scene across pages and a reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await table(page)
  const edit = field(page)
  await cell(page, "01 · Scene name").click()
  await edit.fill("")
  await edit.press("Enter")
  await expect(edit).toBeFocused()
  await expect(page.getByRole("alert")).toContainText("single-line")
  await edit.press("Escape")
  await expect(edit).toHaveValue("Last departure")
  await cell(page, "01 · Scene name").click()
  await edit.fill("One minute left")
  await edit.press("Tab")
  await expect(edit).toHaveValue("INT. STATION HALL - NIGHT")
  await edit.fill("EXT. STATION - NIGHT")
  await edit.press("Shift+Tab")
  await expect(edit).toHaveValue("One minute left")
  await cell(page, "40 · Synopsis").click()
  await edit.fill("A new departure")
  await edit.press("Shift+Enter")
  await edit.press("x")
  await edit.press("Enter")
  await expect(page.locator(".sct-address")).toContainText("C41")
  await expect(edit).toBeFocused()
  await edit.fill("Next page")
  await edit.press("Control+s")
  const q = await saved(page, p)
  expect(q.scenes[0]).toMatchObject({
    title: "One minute left",
    heading: "EXT. STATION - NIGHT",
    choices: p.scenes[0].choices,
  })
  expect(q.scenes[39].synopsis).toBe("A new departure\nx")
  expect(q.scenes[40].synopsis).toBe("Next page")
  await page.reload()
  await button(page, p.title).click()
  await page.getByRole("tab", { name: "Structure", exact: true }).click()
  await button(page, "Scene table").click()
  await expect(cell(page, "41 · Synopsis")).toContainText("Next page")
  await page.getByLabel("Filter scenes", { exact: true }).fill("One minute left")
  await button(page, "Open in script · One minute left").click()
  await expect(page.locator(".scene-title")).toHaveText("One minute left")
})

test("spreadsheet blanks skip filtered rows and undo reverts the entire paste", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const p = await table(page, plan(16))
  const filter = page.getByLabel("Filter scenes", { exact: true })
  await filter.fill("June Chen")
  await expect(cell(page, "01 · Scene name")).toBeVisible()
  await expect(cell(page, "02 · Scene name")).toHaveCount(0)
  await filter.fill("Station hall")
  await expect(page.locator(".sct-grid tbody tr")).toHaveCount(4)
  await cell(page, "01 · Synopsis").click()
  await button(page, "Paste cells").click()
  const review = dialog(page, "Update scenes")
  await review
    .getByLabel("Cells from a spreadsheet")
    .fill('Synopsis\tNotes\n"New\nline"\t\n\t\nCheck the bell\tTomorrow')
  await review.getByText("First row contains headings").click()
  await button(review, "Review changes").click()
  await expect(review).toContainText("Five minutes")
  await expect(review).toContainText("Skipped · 1")
  await button(review, "Back").click()
  await review.getByText("Keep existing values for blank cells").click()
  await button(review, "Review changes").click()
  await expect(review).toContainText("Cells to clear · 1")
  await button(review, "Apply changes · 2").click()
  const q = await saved(page, p)
  expect(q.scenes[0].synopsis).toBe("New\nline")
  expect(q.scenes[0].notes).toBe("")
  expect(q.scenes[4]).toEqual(p.scenes[4])
  expect(q.scenes[8].notes).toBe("Tomorrow")
  expect(q.scenes[0].choices).toEqual(p.scenes[0].choices)
  await page.keyboard.press("Control+z")
  const old = await saved(page, p)
  expect(old.scenes).toEqual(p.scenes)
})

test("append a sequence to a group without rerouting the story and catch a range overrun", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await table(page, plan(16))
  await chooseGroup(page, "Act I")
  await expect(page.locator(".sct-grid tbody tr")).toHaveCount(8)
  await cell(page, "08 · Scene name").click()
  await button(page, "Paste cells").click()
  const review = dialog(page, "Update scenes")
  await review.getByLabel("Cells from a spreadsheet").fill("End\nAnother")
  await button(review, "Review changes").click()
  await expect(review.getByRole("alert")).toContainText("Row 2")
  await button(review, "Cancel").click()
  await button(page, "Append scenes").click()
  const append = dialog(page, "Append scenes")
  await append
    .getByLabel("Cells from a spreadsheet")
    .fill("Waiting room\tINT. HALL\tOren listens.\tAdd music\nBlackout\tEXT. STATION\tThe lights go out.\t")
  await button(append, "Review changes").click()
  await button(append, "Apply changes · 2").click()
  const q = await saved(page, p)
  expect(q.scenes).toHaveLength(18)
  expect(q.scenes[8]).toMatchObject({
    title: "Waiting room",
    section: "Act I",
    notes: "Add music",
    choices: [],
  })
  expect(q.scenes[9].title).toBe("Blackout")
  expect(q.scenes[10].id).toBe(p.scenes[8].id)
  expect(q.scenes[0].choices).toEqual(p.scenes[0].choices)
  await button(page, "Structure").click()
  await expect(page.locator(".structure-sheet")).toContainText("Waiting room")
  await page.keyboard.press("Control+z")
  expect((await saved(page, p)).scenes).toEqual(p.scenes)
})

test("a pasted block keeps its row targets across pages and cell focus survives a narrower viewport", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await table(page)
  await cell(page, "39 · Synopsis").click()
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(page.locator('.sct-grid [data-current="true"]')).toBeInViewport({ ratio: 0.8 })
  await field(page).evaluate((input) => {
    const data = new DataTransfer()
    data.setData("text/plain", "Late arrival\tChime\n\t\nNo return\tBell")
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: data })
    input.dispatchEvent(event)
  })
  const update = dialog(page, "Update scenes")
  await expect(update.getByLabel("Cells from a spreadsheet")).toHaveValue(/Late arrival/)
  await button(update, "Review changes").click()
  await expect(update).toContainText("Return 41")
  await button(update, "Apply changes · 2").click()
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: p.id })).revision)
    .toBeGreaterThan(p.revision)
  const q = await request(page, "get", { id: p.id })
  expect(q.scenes[38].synopsis).toBe("Late arrival")
  expect(q.scenes[39]).toEqual(p.scenes[39])
  expect(q.scenes[40].notes).toBe("Bell")
})

test("editing one matching title advances to the next matching scene instead of overwriting a neighbor", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const source = plan(12)
  source.scenes[3].title = "Signal north"
  source.scenes[7].title = "Signal south"
  const p = await table(page, source)
  await page.getByLabel("Filter scenes", { exact: true }).fill("Signal ")
  await cell(page, "04 · Scene name").click()
  await field(page).fill("Gate closed")
  await field(page).press("Enter")
  await expect(field(page)).toBeFocused()
  await expect(field(page)).toHaveValue("Signal south")
  await field(page).fill("Gate open")
  await field(page).press("Enter")
  const q = await saved(page, p)
  expect(q.scenes[3].title).toBe("Gate closed")
  expect(q.scenes[7].title).toBe("Gate open")
  expect(q.scenes[4]).toEqual(p.scenes[4])
})

test("choose an outline group from the keyboard and return to the whole script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await table(page, plan(12))
  const group = page.getByRole("combobox", { name: "Group" })
  await group.focus()
  await group.press("ControlOrMeta+a")
  await group.pressSequentially("Act II")
  await expect(page.getByRole("option", { name: "Act II", exact: true })).toBeVisible()
  await group.press("ArrowDown")
  await group.press("Enter")
  await expect(page.locator(".sct-grid tbody tr")).toHaveCount(4)
  await expect(cell(page, "09 · Scene name")).toHaveAttribute("aria-label", "09 · Scene name")
  await chooseGroup(page, "All scenes")
  await expect(page.locator(".sct-grid tbody tr")).toHaveCount(12)
})
