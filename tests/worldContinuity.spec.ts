import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { blankEntry } from "../src/worldModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

const checkLine = "The conductor collects the boarding pass."
const pickupLine = "Iris slips the pass inside her coat."
const trackName = "Boarding pass · Custody"
const stampName = "Boarding pass · Validation"

function story() {
  const project = makeProject("Night train", "Last call")
  const [start] = project.scenes
  const office = makeScene("Ticket office")
  const gate = makeScene("Boarding gate")
  project.scenes.push(office, gate)
  start.blocks[0].text = "The whistle sounds."
  start.choices = [
    { ...makeChoice(office.id, "Collect the pass"), id: "collect" },
    { ...makeChoice(gate.id, "Run for the train"), id: "rush" },
  ]
  office.blocks = [{ ...makeBlock("action", pickupLine), id: "pickup" }]
  office.choices = [{ ...makeChoice(gate.id, "Show the pass"), id: "show" }]
  gate.blocks = [
    { ...makeBlock("action", "The gate opens."), id: "opening" },
    { ...makeBlock("action", checkLine), id: "inspect" },
    { ...makeBlock("action", "The conductor closes the ledger."), id: "ledger" },
  ]
  project.characters = [{ id: "iris", name: "Iris Kent", description: "", color: "#447bbb" }]
  project.locations = [{ id: "desk", name: "Booking desk", description: "" }]
  project.world = {
    templates: [{ id: "prop", name: "Props", fields: [], color: "#467799" }],
    entries: [blankEntry("pass", "prop", "Boarding pass"), blankEntry("book", "prop", "Ledger")],
  }
  project.worldTracks = [
    {
      id: "possession",
      entryId: "pass",
      title: "Custody",
      notes: "Reserved for the director",
      initial: "counter",
      states: [
        { id: "counter", label: "On the counter", link: { kind: "location", target: "desk" } },
        { id: "coat", label: "In the coat", link: { kind: "character", target: "iris" } },
        { id: "filed", label: "Filed away", link: { kind: "entry", target: "book" } },
      ],
      events: [
        { id: "take", blockId: "pickup", next: "coat", note: "" },
        {
          id: "hand",
          blockId: "inspect",
          expected: "coat",
          next: "filed",
          note: "Check wardrobe continuity",
        },
        { id: "confirm", blockId: "ledger", expected: "filed", note: "" },
      ],
    },
    {
      id: "stamp",
      title: "Validation",
      entryId: "pass",
      notes: "",
      initial: "valid",
      states: [{ id: "valid", label: "+1 passenger" }],
      events: [{ id: "stampcheck", blockId: "inspect", expected: "valid", note: "" }],
    },
  ]
  return project
}

async function open(page: Page, selectTransfer = true) {
  const { origin } = new URL(page.url())
  async function invoke(action: "save" | "get", payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { action, username: users.editor.username, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const original = await invoke("save", { project: story() })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "World continuity", exact: true }).click()
  const desk = page.locator("section.wct")
  await button(desk, trackName).click()
  const proof = desk.locator(".wct-proof")
  const transfer = desk.locator(".wct-event").filter({ hasText: "Check wardrobe continuity" })
  if (selectTransfer) await transfer.click()
  await expect(proof).toContainText(checkLine)
  return { desk, proof, original, read: () => invoke("get", { id: original.id }) }
}

test("inspect both paths at the same handoff and keep the explicit next state after a failed check", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, proof, original, read } = await open(page)
  await button(desk, "Playable paths").click()
  await expect(proof).toContainText("State mismatch")
  for (const [which, via, before, mismatch] of [
    ["Conflicting path", "Run for the train", "On the counter", true],
    ["Supporting path", "Collect the pass", "In the coat", false],
  ] as const) {
    await button(proof, which).click()
    await expect(proof.locator(".wct-route")).toContainText(via)
    await expect(proof.locator(".wct-compare strong")).toHaveText([before, "Filed away"])
    await expect(proof.locator(".wct-expected")).toHaveAttribute("data-warn", String(mismatch))
    await expect(proof.locator(".wct-origin")).toContainText(mismatch ? "Initial state" : pickupLine)
    await button(proof, "Replay this path").click()
    const player = page.locator(".player")
    await expect(player.locator(".manuscript")).toContainText(checkLine)
    await button(player, "Inspect world").click()
    const sheet = page.getByRole("dialog", { name: "World at this line" })
    await expect(sheet.locator(".wct-line-head p")).toHaveText(checkLine)
    const custody = sheet.locator("article").filter({ hasText: trackName })
    await expect(custody.locator(".wct-compare strong")).toHaveText([before, "Filed away"])
    await expect(custody.locator(".wct-inspection")).toHaveAttribute("data-warn", String(mismatch))
    await expect(sheet.locator("article").filter({ hasText: stampName })).toContainText("+1 passenger")
    await button(sheet, "Close").click()
    await button(player, "Back to world continuity").click()
    await expect(button(proof, which)).toHaveAttribute("aria-pressed", "true")
  }
  await desk.locator(".wct-event").filter({ hasText: "Boarding gate / 3." }).click()
  await expect(proof).toContainText("The check passed.")
  await expect(proof.locator(".wct-origin")).toContainText(checkLine)
  expect(await read()).toEqual(original)
})

test("script order follows the pickup and its origin opens the precise source paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, proof, original, read } = await open(page, false)
  await expect(proof).toContainText("State mismatch")
  await button(desk, "Script order").click()
  await expect(proof).toContainText("The check passed.")
  await expect(proof.locator(".wct-compare strong")).toHaveText(["In the coat", "Filed away"])
  await expect(proof.locator(".wct-route")).toHaveCount(0)
  await proof.locator(".wct-origin button").click()
  await expect(page.locator(".scene-title")).toHaveText("Ticket office")
  await expect(page.locator("#b-pickup")).toBeFocused()
  await button(page.locator(".script-pane"), "World at this line").click()
  const sheet = page.getByRole("dialog", { name: "World at this line" })
  await expect(sheet).toContainText(pickupLine)
  await expect(sheet).toContainText("In the coat")
  await button(sheet, "Close").click()
  expect(await read()).toEqual(original)
})

test("CSV reports filtered checks, protects spreadsheet cells and keeps script wording and notes private", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, proof, original, read } = await open(page)
  await expect(proof).toContainText("State mismatch")
  const exportRows = async () => {
    await button(desk, "Export continuity").click()
    const download = page.waitForEvent("download")
    await button(page.getByRole("dialog", { name: "Export continuity" }), "Export").click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(/\.csv$/i)
    const csv = await readFile(await file.path(), "utf8")
    expect(csv).not.toContain(checkLine)
    expect(csv).not.toContain(pickupLine)
    expect(csv).not.toContain("Check wardrobe continuity")
    expect(csv).not.toContain("Reserved for the director")
    return csv.trimEnd().split(/\r?\n/)
  }
  const all = await exportRows()
  expect(all).toHaveLength(5)
  expect(all[0]).toContain('"View","Event ID"')
  expect(all[0]).toContain('"Conflicting path","Supporting path"')
  expect(all[2]).toContain('"Playable paths","hand"')
  expect(all[2]).toContain('"State mismatch","On the counter",1,1,0')
  expect(all[4]).toContain('"\'+1 passenger"')
  await desk.getByLabel("Find an entry, track or state").fill("Iris Kent")
  await expect(button(desk, stampName)).toHaveCount(0)
  await button(desk, "Script order").click()
  await expect(proof).toContainText("The check passed.")
  const filtered = await exportRows()
  expect(filtered).toHaveLength(4)
  expect(filtered[2]).toContain('"Script order","hand"')
  expect(filtered[2]).toContain('"The check passed."')
  expect(filtered.join("\n")).not.toContain("Validation")
  expect(await read()).toEqual(original)
})

test("deleting the linked character detaches only the state link and undo restores it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, proof, original, read } = await open(page)
  await button(desk, "Script order").click()
  await button(proof.locator(".wct-compare"), "In the coat").click()
  const cast = page.locator(".cast-header")
  await expect(cast.getByRole("textbox", { name: "Name" })).toHaveValue("Iris Kent")
  await button(cast, "Delete · Iris Kent").click()
  await button(page.getByRole("dialog", { name: "Delete · Iris Kent" }), "Delete").click()
  await page.keyboard.press("Control+s")
  const expected = structuredClone(original.worldTracks!)
  delete expected[0].states[1].link
  await expect.poll(async () => (await read()).worldTracks).toEqual(expected)
  expect((await read()).characters).toEqual([])
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).worldTracks).toEqual(original.worldTracks)
  const restored = await read()
  expect(restored.characters).toEqual(original.characters)
  expect(restored.scenes).toEqual(original.scenes)
})

test("author a new condition and two ordered changes from the script and recover them after reload", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { origin } = new URL(page.url())
  async function request(action: string, payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { action, username: users.editor.username, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const original = story()
  delete original.worldTracks
  const p = await request("save", { project: original })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.locator("#b-" + p.scenes[0].blocks[0].id).click()
  await button(page.locator(".script-pane"), "World at this line").click()
  const form = page.getByRole("dialog").last()
  await button(form, "New track").click()
  await button(form, "Condition").click()
  await expect(form.getByRole("textbox", { name: /^Continuity track/ })).toHaveValue("Condition")
  await button(form, "Save").click()
  await expect(form.getByRole("combobox", { name: "Choose a paragraph" })).toHaveValue(/whistle/)
  const choose = async (index: number, label: string) => {
    await form.locator(".select__trigger").nth(index).click()
    await page.getByRole("option", { name: label, exact: true }).click()
  }
  await expect(button(form, "Save")).toBeDisabled()
  await choose(0, "Intact")
  await choose(1, "Damaged")
  await form.getByLabel("Notes").fill("A crease across the serial number.")
  await button(form, "Save").click()
  await expect(form.locator(".wct-compare strong")).toHaveText(["Intact", "Damaged"])
  await button(form, "Add event here · Condition").click()
  await choose(0, "Damaged")
  await choose(1, "Destroyed")
  await expect(form.locator(".ke-sequence-list")).toContainText("1 · Intact → Damaged")
  await button(form, "Save").click()
  await expect(form.locator(".wct-compare strong")).toHaveText(["Intact", "Destroyed"])
  await expect(form.locator(".wct-inspection[data-warn=false]")).toHaveCount(2)
  await button(form, "Close").click()
  await page.keyboard.press("Control+s")
  const read = () => request("get", { id: p.id })
  await expect.poll(async () => (await read()).worldTracks?.[0]?.events.length).toBe(2)
  const track = (await read()).worldTracks![0]
  expect(track.entryId).toBe("pass")
  expect(track.events[0].blockId).toBe(p.scenes[0].blocks[0].id)
  expect(track.events[0].next).toBe(track.events[1].expected)
  expect(track.events[1].next).toBe(track.states[2].id)
  await page.reload()
  await button(page, p.title).click()
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "World continuity", exact: true }).click()
  const desk = page.locator(".wct")
  await expect(desk.locator(".wct-event")).toHaveCount(2)
  await expect(desk.locator(".wct-event").first()).toContainText("A crease across the serial number.")
  await button(desk, "Edit track").click()
  await button(form, "Damaged").click()
  await expect(button(form, "Remove · Damaged")).toBeDisabled()
  await form.getByLabel("Notes").fill("Folded twice.")
  await page.keyboard.press("Escape")
  await expect(form).toContainText("Discard unsaved field changes?")
  await button(form, "Cancel").click()
  await expect(form.getByLabel("Notes")).toHaveValue("Folded twice.")
  await button(form, "Cancel").click()
  await button(form, "Discard").click()
  await expect(form).toHaveCount(0)
  expect((await read()).worldTracks![0].notes).toBe("")
})

test("inspect event proof and return to the list on a compact screen", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { desk, proof } = await open(page)
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(proof).toBeVisible()
  await expect(proof).toContainText("State mismatch")
  await button(desk, "Events").click()
  await expect(desk.locator(".wct-event").first()).toBeVisible()
  await button(desk, "Tracks").click()
  await expect(button(desk, trackName)).toBeVisible()
  await button(desk, stampName).click()
  await desk.locator(".wct-event").first().click()
  await expect(proof).toBeVisible()
  expect(await desk.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(3)
})
