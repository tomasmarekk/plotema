import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeProject, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
const modal = (p: Page) => p.getByRole("dialog").last()
const table = (p: Page) => p.locator(".cw-desk")
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), response.ok() ? action : action + " " + (await response.text())).toBe(200)
  return response.json()
}

async function start(page: Page, extra = 0, dialogue = false) {
  const project = makeProject("The Sounding Bell", "Low tide")
  project.characters = [
    [
      "Mara Vale",
      "Lena Ford",
      "MAR-ah",
      "Keep the pace deliberate. Leave the last word hanging.",
      "Harbour master",
      "42",
    ],
    ["Eli Ward", "", "EE-lie", "A calm voice over a bad signal", "Radio operator", "35"],
    ["Ida Beck", "Jo York", "EYE-dah", "Very precise, never hurried", "Archivist", "58"],
    ["Nico Alves", "", "NEE-ko", "Talks faster around Mara", "Deckhand", "23"],
    ["Rosalind Hart", "May Park", "ROZ-a-lind", "Quiet authority", "Station chief", "51"],
    ["Vincent Bell", "", "VIN-sent", "Keep it light", "Engineer", "31"],
    ["June Winter", "Kim Tran", "June", "Short, clipped sentences", "Diver", "28"],
    ["Peter Lang", "Sol Keen", "PEE-ter", "", "Harbour pilot", "44"],
    ...Array.from({ length: extra }, (_, i) => ["Crew " + (i + 1), "", "", "", "Crew", ""]),
  ].map(([name, actor, pronunciation, voice, role, age], i) => ({
    id: "cast" + i,
    name,
    description: "",
    color: ["#8db7f7", "#efb986", "#aaba85", "#d4a0d4"][i % 4],
    profile: { actor, pronunciation, voice, role, age, notes: "Keep internal" },
  }))
  project.scenes[0].castIds = ["cast1", "cast3"]
  project.storylines = [
    {
      id: "thread",
      title: "Lost at sea",
      color: "#87abc3",
      status: "draft",
      summary: "",
      beats: [
        { id: "beat", sceneId: project.scenes[0].id, title: "Alarm", description: "", status: "draft" },
      ],
    },
  ]
  if (dialogue) {
    const line = (id: string, speaker: string, voice: "pending" | "pickup" | "recorded" = "pending") => ({
      id,
      speaker,
      kind: "dialogue" as const,
      text: "Wait for the bell.",
      meta: { voice },
    })
    project.scenes[0].blocks = [
      line("m", "cast0", "pickup"),
      line("e", "cast1"),
      line("n", "cast3"),
      line("nn", "cast3", "recorded"),
      line("nnn", "cast3"),
    ]
    project.scenes.push({
      ...project.scenes[0],
      id: "second",
      title: "Tower",
      castIds: [],
      blocks: [line("r", "cast4", "pickup"), line("rr", "cast4", "pickup")],
    })
    project.scenes.push({
      ...project.scenes[0],
      id: "third",
      title: "Pilot",
      productionNumber: "03",
      omitted: true,
      castIds: [],
      blocks: [line("z", "cast5", "pickup")],
    })
  }
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Character table").click()
  await expect(table(page)).toBeVisible()
  await expect(button(table(page), "Mara Vale · Voice actor")).toHaveText("Lena Ford")
  return () => request(page, "get", { id: saved.id })
}
test("edit individual cells, follow a beat and fill only the missing actors in one undoable change", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page)
  const d = table(page)
  await page.screenshot({ path: "target/characters-table.png" })
  await button(d, "Mara Vale · Voice actor").click()
  const box = d.getByRole("textbox", { name: "Edit cell" })
  await expect(box).toBeFocused()
  await box.fill("Jay Park")
  await box.press("Enter")
  await expect(button(d, "Mara Vale · Voice actor")).toHaveText("Jay Park")
  await expect(box).toBeFocused()
  await box.fill("Discard")
  await box.press("Escape")
  await expect(box).not.toBeFocused()
  await expect(button(d, "Eli Ward · Voice actor")).toHaveText("—")
  await button(d, "Mara Vale · Age").click()
  await expect(box).toBeFocused()
  await box.fill("43")
  await box.press("Control+s")
  await expect.poll(async () => (await read()).characters[0].profile?.age).toBe("43")
  await button(d, "Eli Ward · Voice actor").click()
  await expect(box).toBeFocused()
  await box.press("Escape")
  await expect(box).not.toBeFocused()
  await button(d, "Storylines").click()
  await page.getByRole("menuitem", { name: "Lost at sea" }).click()
  await expect(button(d, "Storylines · Lost at sea")).toBeVisible()
  await expect(d.locator(".cw-person")).toHaveCount(2)
  await button(d, "Fill column · 2").click()
  const m = modal(page)
  await m.getByRole("textbox", { name: "Value" }).fill("Pat Li")
  await button(m, "Compare changes").click()
  await expect(m.locator(".cw-proposal")).toHaveCount(2)
  await m.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  await button(m, "Apply selected edits · 2").click()
  await expect(button(d, "Eli Ward · Voice actor")).toHaveText("Pat Li")
  const p = await read()
  expect(p.characters[0].profile?.actor).toBe("Jay Park")
  expect(p.characters[3].profile?.actor).toBe("Pat Li")
  expect(p.characters[5].profile?.actor).toBe("")
  await button(d, "Undo").click()
  await expect(button(d, "Eli Ward · Voice actor")).toHaveText("—")
  await expect.poll(async () => (await read()).characters[3].profile?.actor).toBe("")
})
test("paste multiple columns in display order, preserve unchecked clears, export and review an Excel copy", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page)
  const d = table(page)
  await button(d, "Export · 8").click()
  const m = modal(page)
  const [out] = await Promise.all([page.waitForEvent("download"), button(m, "Export workbook").click()])
  const path = await out.path()
  expect((await readFile(path)).subarray(0, 2).toString()).toBe("PK")
  await button(d, "Paste cells").click()
  await m
    .getByRole("textbox", { name: "Cells from a spreadsheet" })
    .fill("Sofia Reed\tMAH-ra\nSam Hayes\tEE-lye\n\tAY-dah")
  await button(m, "Compare changes").click()
  await expect(m.locator(".cw-proposal")).toHaveCount(6)
  await m.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  await page.screenshot({ path: "target/characters-review.png", animations: "disabled" })
  await button(m, "Apply selected edits · 5").click()
  await expect(button(d, "Mara Vale · Voice actor")).toHaveText("Sofia Reed")
  expect((await read()).characters[2].profile?.actor).toBe("Jo York")
  await button(d, "Import XLSX").click()
  await m.locator("input[type=file]").setInputFiles(path)
  await button(m, "Compare changes").click()
  await expect(m).toContainText("No proposed changes")
  await button(m, "Cancel").click()
  await button(d, "Profile · Eli Ward").click()
  await expect(d).toHaveCount(0)
})
test("add a custom field, fill a filtered selection across pages and verify a single full-project undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page, 65)
  const d = table(page)
  await expect(d.locator("thead th").first()).toHaveText("")
  await expect(d.locator(".cw-mark-all")).toBeVisible()
  await button(d, "Arrange columns").click()
  const m = modal(page)
  await m.getByRole("textbox", { name: "Custom fields" }).fill("Recording unit")
  await button(m, "Add column").click()
  await button(m, "← · Recording unit").click()
  await page.screenshot({ path: "target/characters-columns.png", animations: "disabled" })
  await button(m, "Save").click()
  await expect(button(d, "Mara Vale · Recording unit")).toBeAttached()
  await d.getByRole("textbox", { name: "Find a character" }).fill("Crew")
  await expect(d.locator(".cw-person").first()).toContainText("Crew 1")
  await expect(d.locator(".pagination__summary")).toContainText("/ 65")
  await d.getByRole("checkbox", { name: "Select matching characters" }).press("Space")
  await expect(d.locator(".table__footer")).toContainText("Selected · 65")
  await expect(button(d, "Export · 65")).toBeEnabled()
  await d.getByRole("checkbox", { name: "Selected · Crew 1", exact: true }).press("Space")
  await expect(d.locator(".table__footer")).toContainText("Selected · 64")
  const first = d.locator("[data-cw-row='cast8']")
  await expect(first.getByRole("checkbox")).not.toBeChecked()
  await first.locator(".checkbox__control").click()
  await expect(first.getByRole("checkbox")).toBeChecked()
  await first.press("Space")
  await expect(first.getByRole("checkbox")).not.toBeChecked()
  await button(d, "Fill column · 64").click()
  await button(m, "Column").click()
  await page.getByRole("menuitem", { name: "Recording unit", exact: true }).click()
  await m.getByRole("textbox", { name: "Value" }).fill("South")
  await button(m, "Compare changes").click()
  await m.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  await button(m, "Apply selected edits · 64").click()
  await expect(button(d, "Crew 2 · Recording unit")).toHaveText("South")
  const p = await read()
  expect(p.characters[8].profile?.fields).toBeUndefined()
  expect(p.characters.at(-1)?.profile?.fields).toEqual([{ name: "Recording unit", value: "South" }])
  expect(p.characters.every((c) => c.profile?.notes === "Keep internal")).toBe(true)
  await button(d, "Undo").click()
  await expect.poll(async () => (await read()).characters.filter((c) => c.profile?.fields).length).toBe(0)
})
test("a stale paste into a sorted table cannot overwrite another editor", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const read = await start(page)
  const d = table(page)
  await d.getByRole("columnheader", { name: "Character", exact: true }).click()
  await expect(d.locator(".cw-person").first()).toContainText("Eli Ward")
  await button(d, "Eli Ward · Voice actor").click()
  const editor = d.getByRole("textbox", { name: "Edit cell" })
  await expect(editor).toBeFocused()
  await editor.evaluate((el) => {
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: { getData: () => "Tom\tEE-lee\nPat\tEye-da" } })
    el.dispatchEvent(event)
  })
  const m = modal(page)
  await button(m, "Compare changes").click()
  await expect(m.locator(".cw-proposal").first()).toContainText("Eli Ward")
  await expect(m.locator(".cw-proposal").last()).toContainText("Ida Beck")
  await m.getByRole("checkbox", { name: "Select ready edits" }).press("Space")
  const project = await read()
  project.characters[1].profile!.actor = "Rae"
  const next = await request(page, "save", { project })
  await button(m, "Apply selected edits · 4").click()
  await expect(m.getByRole("alert")).toContainText("A newer revision")
  expect(await read()).toEqual(next)
})
test("keep the filter and edits accessible on small screens", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await start(page)
  const d = table(page)
  for (const width of [1100, 812, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await expect
      .poll(() =>
        d.evaluate((node) => {
          const rect = (css: string) => node.querySelector(css)!.getBoundingClientRect()
          const icon = rect(".world-search svg"),
            input = rect(".world-search input"),
            area = rect(".world-search"),
            bar = rect(".cw-bar textarea")
          return (
            input.width > 96 &&
            icon.width >= 13 &&
            icon.right <= input.left &&
            input.right <= area.right + 0.5 &&
            bar.right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1
          )
        }),
      )
      .toBe(true)
  }
  await d.locator(".world-search svg").click()
  await expect(d.getByRole("textbox", { name: "Find a character" })).toBeFocused()
  await d.getByRole("textbox", { name: "Find a character" }).fill("Mara")
  await expect(d.locator(".cw-person")).toHaveCount(2)
  await d.getByRole("textbox", { name: "Find a character" }).fill("Mara Vale")
  await expect(d.locator(".cw-person")).toHaveCount(1)
  await page.screenshot({ path: "target/characters-compact.png", animations: "disabled" })
})

test("Enter follows the intended character when a filter moves them across a page boundary", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page, 65)
  const d = table(page)
  await button(d, "Missing value").click()
  await page.getByRole("menuitem", { name: "Voice actor", exact: true }).click()
  await expect(button(d, "Missing value · Voice actor")).toBeVisible()
  const edit = d.getByRole("textbox", { name: "Edit cell" })
  await button(d, "Crew 37 · Voice actor").click()
  await expect(edit).toBeFocused()
  await edit.fill("One")
  await edit.press("Enter")
  await expect(edit).toBeFocused()
  await expect(d.locator("[data-active=true]")).toHaveAttribute("data-cw", "cast45")
  await edit.fill("Two")
  await edit.press("Control+s")
  await expect
    .poll(async () => (await read()).characters.slice(44, 47).map((c) => c.profile?.actor))
    .toEqual(["One", "Two", ""])
  await button(d, "Crew 39 · Voice actor").click()
  await expect(edit).toBeFocused()
  await edit.fill("Three")
  await edit.press("Tab")
  await expect(button(d, "Crew 39 · Voice actor")).toHaveCount(0)
  await expect(edit).not.toBeFocused()
})

async function openView(page: Page, name: string, current?: string) {
  await button(table(page), current ? "Views · " + current : "Views").click()
  await modal(page).locator(".dv-row").filter({ hasText: name }).click()
  await expect(modal(page)).toHaveCount(0)
}

test("a live production view never widens the batch when its last checked role is assigned", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page, 0, true)
  const d = table(page)
  await openView(page, "Uncast speaking roles")
  const rows = d.locator(".cw-person")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("Nico Alves")
  await expect(d.locator("[data-measure='count:lines']")).toHaveText(["3", "1"])
  await d.getByRole("checkbox", { name: "Selected · Nico Alves", exact: true }).press("Space")
  await button(d, "Nico Alves · Voice actor").click()
  const edit = d.getByRole("textbox", { name: "Edit cell" })
  await edit.fill("Avery Reed")
  await edit.press("Control+s")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Eli Ward")
  await expect(d.getByRole("status").filter({ hasText: "Selected rows outside this view" })).toContainText(
    "1",
  )
  for (const name of ["Fill column · 0", "Export · 0", "Paste cells"])
    await expect(button(d, name)).toBeDisabled()
  await expect.poll(async () => (await read()).characters[3].profile?.actor).toBe("Avery Reed")
  expect((await read()).characters[1].profile?.actor).toBe("")
  await button(d, "Clear selection").click()
  await expect(button(d, "Fill column · 1")).toBeEnabled()
  await button(d, "Views · Uncast speaking roles").click()
  const library = modal(page)
  await expect(library.locator(".dv-row[aria-current=true]")).toContainText("Uncast speaking roles")
  await expect(button(library, "Update view")).toHaveCount(0)
  await expect(button(library, "Delete view")).toHaveCount(0)
  await library.locator(".dv-row").filter({ hasText: "Roles with pickups" }).click()
  await expect(library).toHaveCount(0)
  await expect(button(d, "Views · Roles with pickups")).toHaveAccessibleDescription("")
  await expect(rows).toHaveCount(2)
  await expect(d.locator("[data-measure='count:pickup']")).toHaveText(["2", "1"])
  await button(d, "Storylines").click()
  await page.getByRole("menuitem", { name: "Lost at sea" }).click()
  await expect(button(d, "Storylines · Lost at sea")).toBeVisible()
  await expect(button(d, "Views · Roles with pickups")).toHaveAccessibleDescription("Modified")
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Mara Vale")
})

test("combine live line and casting rules, sort, share and reopen an independent view", async ({
  page,
  browser,
  signIn,
}) => {
  test.setTimeout(75000)
  await signIn(page, "editor")
  const read = await start(page, 0, true)
  const before = await read()
  const d = table(page),
    m = modal(page)
  const choose = async (index: number, name: string) => {
    await m.locator(".select__trigger").nth(index).click()
    await page.getByRole("option", { name, exact: true }).click()
  }
  const save = async () => {
    await button(m, "Save").click()
    await expect(m).toHaveCount(0)
  }
  await expect(button(d, "Filter")).toHaveAccessibleDescription("Advanced filters")
  await button(d, "Filter").click()
  await button(m, "Add condition").click()
  await choose(0, "Lines")
  await choose(1, "At least")
  const input = m.locator(".dv-rule input.input").first()
  await input.fill("-1")
  await expect(button(m, "Save")).toBeDisabled()
  await input.fill("1")
  await button(m, "AND · Add condition").click()
  await choose(2, "Voice actor")
  await choose(3, "Is empty")
  await button(m, "Add alternative group").click()
  await choose(4, "Pickup")
  await m.locator(".dv-rule input.input").last().fill("1")
  await expect(m.getByRole("status")).toContainText("4 / 8")
  await page.screenshot({ path: "target/characters-filters.png", animations: "disabled" })
  await save()
  await expect(d.locator(".cw-person")).toHaveCount(4)
  await expect(button(d, "Filter · 3")).toHaveAccessibleDescription("Advanced filters")
  await button(d, "Sort").click()
  await button(m, "Add sort").click()
  await choose(0, "Lines")
  await choose(1, "Descending")
  await button(m, "Add sort").click()
  await save()
  await expect(d.locator(".cw-person")).toHaveText([/Nico Alves/, /Rosalind Hart/, /Eli Ward/, /Mara Vale/])
  await expect(d.locator("[data-measure='count:lines']")).toHaveText(["3", "2", "1", "1"])
  await button(d, "Save as new view").click()
  await m.getByLabel("Name", { exact: true }).fill("Booth A")
  await m.getByRole("checkbox", { name: "Share with project editors" }).press("Space")
  await expect(m).toContainText("Editors can see")
  await save()
  await expect(button(d, "Views · Booth A")).toHaveText("Booth A")
  await expect(d.locator(".dv-current i")).toHaveCount(0)
  await button(d, "Arrange columns").click()
  await m.getByRole("checkbox", { name: "Voice actor", exact: true }).press("Space")
  await expect(button(m, "Save")).toBeDisabled()
  await expect(m.getByRole("alert")).toContainText("Keep columns")
  await button(m, "Cancel").click()
  await button(d, "Profile · Nico Alves").click()
  await button(page, "Character table").click()
  await expect(button(d, "Views · Booth A")).toHaveText("Booth A")
  await expect(d.locator(".cw-person")).toHaveCount(4)
  const field = d.getByRole("textbox", { name: "Find a character" })
  await field.fill("Mara")
  await expect(d.locator(".dv-current i")).toHaveCount(1)
  await expect(button(d, "Views · Booth A")).toHaveAccessibleDescription("Modified")
  await button(d, "Save as new view").click()
  await m.getByLabel("Name", { exact: true }).fill("Only Mara")
  await save()
  const other = await browser.newPage({ viewport: { width: 1250, height: 840 } })
  try {
    await signIn(other, "admin")
    await button(other, "Refresh projects").click()
    await button(other, before.title).click()
    await other.getByRole("tab", { name: "Characters", exact: true }).click()
    await button(other, "Character table").click()
    await button(table(other), "Views").click()
    const form = modal(other)
    await expect(form.locator(".dv-row").filter({ hasText: "Booth A" })).toBeVisible()
    await expect(form).not.toContainText("Only Mara")
    await form.locator(".dv-row").filter({ hasText: "Booth A" }).click()
    await expect(table(other).locator(".cw-person")).toHaveCount(4)
    await button(table(other), "Views · Booth A").click()
    await expect(button(form, "Update view")).toHaveCount(0)
    await expect(button(form, "Delete view")).toHaveCount(0)
  } finally {
    await other.close()
  }
  await openView(page, "Booth A", "Only Mara")
  await page.mouse.move(1, 1)
  await page.screenshot({ path: "target/characters-queue.png", animations: "disabled" })
  await button(d, "Views · Booth A").click()
  await expect(m).toContainText("Only Mara")
  await page.screenshot({ path: "target/characters-views.png", animations: "disabled" })
  await button(m, "Update view").click()
  await m.getByLabel("Name", { exact: true }).fill("Director review")
  await save()
  await button(d, "Views · Director review").click()
  await button(m, "Delete view").click()
  await button(m, "Delete").click()
  await expect(m).toHaveCount(0)
  const list = await request<{ name: string }[]>(page, "castViewList", { id: before.id })
  expect(list.map((v) => v.name)).toEqual(["Only Mara"])
  expect(await read()).toEqual(before)
})

test("a missing storyline leaves the cast empty and a concurrent view update cannot be overwritten", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const read = await start(page)
  const project = await read()
  const seed = {
    id: project.id,
    viewId: "pier",
    name: "Archive",
    shared: false,
    version: 0,
    settings: {
      columns: ["actor", "field:Recording unit"],
      missing: "",
      query: "",
      story: "absent",
      sorts: [],
      groups: [],
    },
  }
  await request(page, "castViewSave", seed)
  await openView(page, seed.name)
  const d = table(page),
    m = modal(page)
  await expect(d.locator(".cw-person")).toHaveCount(0)
  await expect(d.locator(".cw-outside")).toContainText("unavailable")
  await expect(button(d, "Export · 0")).toBeDisabled()
  await expect(button(d, "Save as new view")).toBeDisabled()
  await button(d, "Clear filters").click()
  await expect(button(d, "Eli Ward · Recording unit")).toBeAttached()
  await request(page, "castViewSave", { ...seed, name: "Renamed", version: 1 })
  await button(d, "Views · Archive").click()
  await button(m, "Update view").click()
  await button(m, "Save").click()
  await expect(m.getByRole("alert")).toContainText("The saved view changed")
  await button(m, "Cancel").click()
  await openView(page, "Renamed", "Archive")
  await button(d, "Reset view").click()
  await expect(d.locator(".cw-person")).toHaveCount(8)
  expect(await read()).toEqual(project)
})
