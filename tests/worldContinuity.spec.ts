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

async function api(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function paged(page: Page, grow = false) {
  page.on("pageerror", (e) => { throw e })
  const project = story()
  project.facts = [{
    id: "departure", title: "Departure time", notes: "", initial: [],
    events: [
      { id: "remember", kind: "learn", blockId: "pickup", characterId: "iris" },
      { id: "ask", kind: "knows", blockId: "inspect", characterId: "iris" },
    ],
  }]
  const { id } = await api(page, grow ? "save" : "createPagedScript", { project })
  if (grow) {
    for (let i = 0; i < 518; i++) {
      const row = makeScene("Line " + i)
      row.notes = ("Production notes for " + i + " – Morning train ").repeat(452)
      row.blocks[0].text = "A distant light, number " + i
      if (i === 517) row.blocks.push({ ...makeBlock("action", "Étoile by the tracks"), id: "last" })
      project.scenes.push(row)
    }
    expect(Buffer.byteLength(JSON.stringify(project))).toBeGreaterThan(8 * 1024 * 1024)
    await api(page, "expandScript", { id, revision: 1, project: { ...project, revision: 1 } })
  }
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  const reader = page.locator(".pg-head")
  await expect(page.locator(".pg-scroll")).toContainText("The whistle sounds.")
  const shell = page.locator(".script-world")
  const bar = shell.locator("header").first()
  const proof = shell.locator(".kn-proof")
  const sheet = page.getByRole("dialog").last()
  return { reader, shell, bar, proof, sheet, id, project }
}

test("paged knowledge compares both paths at the checked paragraph and saves a fix after growth", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { id, reader, shell, bar, proof, sheet, project } = await paged(page, true)
  const actions: string[] = []
  const checks: object[] = []
  const offsets: number[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action === "scriptContinuityCheck") checks.push(payload)
    if (action === "scriptWorld") offsets.push(payload.offset)
  })
  await button(reader, "Knowledge").click()
  await expect(proof).toContainText("This character has not learned the fact.")
  expect(offsets).toEqual([0, 256, 512])
  await expect(shell.locator(".kn-detail > small")).toHaveText(["No one"])
  await expect(shell.locator(".kn-card").last()).toContainText("Boarding gate / 2")
  for (const [which, via, known] of [
    ["Conflicting path", "Run for the train", false],
    ["Supporting path", "Collect the pass", true],
  ] as const) {
    await button(proof, which).click()
    await expect(proof.locator(".kn-step").nth(1)).toContainText(via)
    await expect(proof.locator(".kn-delta > div").first().locator("button > span[dir]")).toHaveCount(known ? 1 : 0)
    if (!known && process.env.PLOTEMA_PAGE_SHOTS) {
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/knowledge-" + browserName + ".png", animations: "disabled" })
    }
    await button(proof, "Replay this path").click()
    const play = page.locator(".script-playback")
    await expect(play.locator(".read-page")).toContainText(checkLine)
    await button(play, "Inspect knowledge").click()
    await expect(sheet.locator(".kn-ledger-top")).toContainText(checkLine)
    await expect(sheet.locator(".kn-happened>.kn-alert")).toHaveCount(known ? 0 : 1)
    await button(sheet, "Close").click()
    await button(play, "Back to knowledge").click()
    await expect(button(proof, which)).toHaveAttribute("aria-pressed", "true")
  }
  await button(shell, "Edit fact").click()
  await sheet.getByRole("checkbox", { name: "Iris Kent" }).press("Space")
  await button(sheet, "Save").click()
  await expect(button(shell, "Needs attention 0")).toBeVisible()
  await button(bar, "Undo").click()
  await expect(button(shell, "Needs attention 1")).toBeVisible()
  await expect(shell.locator(".kn-detail > small")).toHaveText(["No one"])
  await button(bar, "Redo").click()
  await expect(button(shell, "Needs attention 0")).toBeVisible()
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 3")
  await shell.locator(".kn-card").last().click()
  await expect(proof).toContainText("The check passed.")
  await button(proof, "Show in script").click()
  await expect(page.locator(".pg-scroll [data-current-line]")).toContainText(checkLine)
  expect(checks.length).toBeGreaterThan(4)
  expect(JSON.stringify(checks)).not.toContain("Production notes")
  expect(JSON.stringify(checks)).not.toContain(checkLine)
  expect(actions.filter((s) => ["get", "save", "compactScript", "copyScript"].includes(s))).toEqual([])
  const notes = project.scenes.slice(3, 380).map((s) => ({ id: s.id, before: s.notes, after: "" }))
  await api(page, "saveScriptCards", { id, revision: 3, notes })
  const full = await api(page, "compactScript", { id, revision: 4 })
  expect(full.id).toBe(id)
  expect(full.facts[0].initial).toEqual(["iris"])
  expect(full.worldTracks).toEqual(project.worldTracks)
  expect(full.scenes[2]).toEqual(project.scenes[2])
})

test("paged World opens track proof, replays at the exact line and exports a private-safe report", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { reader, bar, sheet, shell } = await paged(page)
  await button(reader, "World").click()
  await button(shell.locator(".world-panel"), "World continuity").click()
  const desk = shell.locator("section.wct")
  const proof = desk.locator(".wct-proof")
  await expect(proof).toContainText("State mismatch")
  await expect(proof.locator(".wct-compare strong")).toHaveText(["On the counter", "Filed away"])
  await button(proof, "Supporting path").click()
  await expect(proof.locator(".wct-compare strong")).toHaveText(["In the coat", "Filed away"])
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/continuity-" + browserName + ".png", animations: "disabled" })
  }
  await button(proof, "Replay this path").click()
  const play = page.locator(".script-playback")
  await button(play, "Inspect world").click()
  await expect(sheet.locator(".wct-line-head p")).toHaveText(checkLine)
  await expect(sheet.locator("article").filter({ hasText: trackName }).locator(".wct-compare strong"))
    .toHaveText(["In the coat", "Filed away"])
  await button(sheet, "Close").click()
  await button(play, "Back to world continuity").click()
  await button(desk, "Export continuity").click()
  const download = page.waitForEvent("download")
  await button(sheet, "Export").click()
  const csv = await readFile(await (await download).path(), "utf8")
  expect(csv).toContain("State mismatch")
  expect(csv).not.toContain(checkLine)
  expect(csv).not.toContain("Reserved for the director")
  await expect(bar).toContainText("Revision 1")
  await proof.locator(".wct-origin button").click()
  await expect(page.locator(".pg-scroll [data-current-line]")).toContainText(pickupLine)
})

test("paged disclosure can be moved to a late unmarked paragraph and recovered after a stale save", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { reader, bar, proof, sheet, shell, id } = await paged(page, true)
  await button(reader, "Knowledge").click()
  await expect(proof).toContainText("This character has not learned the fact.")
  await button(proof, "Edit event").click()
  const scope = sheet.getByRole("combobox", { name: "Scene" })
  await scope.fill("All scenes")
  await page.getByRole("option", { name: /All scenes/ }).click()
  const input = sheet.getByRole("textbox", { name: "Search paragraphs" })
  await input.fill("distant light")
  await button(sheet, "Next page of matches").click()
  await expect(sheet.locator(".ke-line").first()).toContainText("number 64")
  await input.fill("etoile")
  await sheet.locator(".ke-line").filter({ hasText: "Étoile by the tracks" }).click()
  await button(sheet, "Save").click()
  await expect(shell.locator(".kn-card").last()).toContainText("Line 517 / 2")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 3")
  await button(shell, "Edit fact").click()
  await sheet.getByRole("textbox", { name: "Notes" }).fill("Check this with the director")
  await button(sheet, "Save").click()
  const revised = await api(page, "scriptWorld", { id, revision: 3, continuity: true })
  expect(revised.catalog.continuity.facts[0].events[1].blockId).toBe("last")
  await api(page, "saveScriptWorld", {
    id, revision: 3, entries: [], templates: [], removeEntries: [], removeTemplates: [], assets: [],
    continuity: {
      facts: [{ ...revised.catalog.continuity.facts[0], notes: "Changed elsewhere" }],
      tracks: [], removeFacts: [], removeTracks: [],
    },
  })
  await button(bar, "Save").click()
  await button(shell, "Copy changes").click()
  const edit = JSON.parse(await sheet.getByRole("textbox").inputValue())
  expect(edit.continuity.facts[0].notes).toBe("Check this with the director")
  expect(edit.continuity.tracks).toEqual([])
  expect(edit.revision).toBe(3)
  expect(edit).not.toHaveProperty("scenes")
})

test("paged line inspection authors knowledge and state on the same paragraph without losing text", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { reader, id, project, shell, bar, sheet } = await paged(page)
  const edit = button(page, "Edit paragraph · 1")
  await edit.click()
  const form = page.locator(".pg-rewrite")
  await form.getByRole("textbox").fill("Unsaved script correction")
  await expect(button(form, "Inspect knowledge")).toBeDisabled()
  await form.getByRole("textbox").fill("The whistle sounds.")
  await button(form, "Inspect knowledge").click()
  await expect(sheet.locator(".kn-ledger-top")).toContainText("The whistle sounds.")
  await button(sheet, "New fact").click()
  await sheet.getByRole("textbox", { name: /^Title/ }).fill("The second departure")
  await button(sheet, "Save").click()
  await expect(sheet.locator(".ke-preview")).toContainText("The whistle sounds.")
  await sheet.getByRole("combobox", { name: "Character" }).fill("Iris")
  await page.getByRole("option", { name: /Iris Kent/ }).click()
  await button(sheet, "Save").click()
  const record = sheet.locator(".kn-record").filter({ hasText: "The second departure" })
  await expect(record).toContainText("After this lineIris Kent")
  await button(record, "Open knowledge · The second departure").click()
  await expect(shell.locator(".kn-detail h2")).toHaveText("The second departure")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  await button(bar, "Close").click()
  await expect(reader).toBeVisible()
  await edit.click()
  await button(form, "Inspect world").click()
  await expect(sheet.locator(".wct-line-head p")).toHaveText("The whistle sounds.")
  await button(sheet, "Add event here · Custody").click()
  await expect(sheet.locator(".ke-preview")).toContainText("The whistle sounds.")
  await sheet.locator(".select__trigger").nth(1).click()
  await page.getByRole("option", { name: "In the coat", exact: true }).click()
  await sheet.getByLabel("Notes").fill("Early pickup")
  await button(sheet, "Save").click()
  await expect(sheet.locator("article").filter({ hasText: trackName }).locator(".wct-compare strong"))
    .toHaveText(["On the counter", "In the coat"])
  await button(sheet, "Close").click()
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 3")
  const full = await api(page, "compactScript", { id, revision: 3 })
  expect(full.facts[1].events[0]).toMatchObject({ blockId: project.scenes[0].blocks[0].id, characterId: "iris" })
  expect(full.worldTracks[0].events).toContainEqual(expect.objectContaining({
    blockId: project.scenes[0].blocks[0].id, next: "coat", note: "Early pickup",
  }))
  expect(full.scenes).toEqual(project.scenes)
})

test("paged track editing reanchors a state to an unmarked line and keeps it through a lost response", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { reader, id, shell, bar, sheet } = await paged(page)
  const writes: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptWorld") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await button(reader, "Knowledge").click()
  await button(bar, "World continuity").click()
  const desk = shell.locator(".wct")
  await button(desk, trackName).click()
  const event = desk.locator(".wct-event-row").filter({ hasText: "Check wardrobe continuity" })
  await event.getByRole("button", { name: /^Edit event/ }).click()
  await sheet.locator(".ke-line").filter({ hasText: "The gate opens." }).click()
  await expect(sheet.locator(".ke-preview")).toContainText("The gate opens.")
  await button(sheet, "Save").click()
  await expect(event).toContainText("Boarding gate / 1.1")
  await button(bar, "Save").click()
  await expect(bar).toContainText("Revision 2")
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(writes[0]).toMatchObject({ continuity: { tracks: [{ id: "possession" }], facts: [] } })
  expect(JSON.stringify(writes[0])).not.toContain("The gate opens.")
  const data = await api(page, "scriptWorld", { id, revision: 2, continuity: true })
  expect(data.catalog.continuity.worldTracks[0].events.find((e: { id: string }) => e.id === "hand").blockId)
    .toBe("opening")
})

test("paged playback opens a read-only inspector for its actual route and returns to the same decision", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { reader, sheet } = await paged(page)
  await button(reader, "Play from here").click()
  const play = page.locator(".script-playback")
  await button(play, "Collect the pass").click()
  await expect(button(play, "Show the pass")).toBeEnabled()
  await button(play, "Inspect knowledge").click()
  await expect(sheet.locator(".kn-ledger-top")).toContainText(pickupLine)
  await expect(sheet.locator(".kn-pair")).toContainText("After this lineIris Kent")
  await expect(button(sheet, "New fact")).toHaveCount(0)
  await button(sheet, "Close").click()
  await button(play, "Inspect world").click()
  await expect(sheet.locator(".wct-line-head p")).toHaveText(pickupLine)
  await expect(sheet.locator("article").filter({ hasText: trackName }).locator(".wct-compare strong"))
    .toHaveText(["On the counter", "In the coat"])
  await expect(button(sheet, "New track")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(button(play, "Show the pass")).toBeEnabled()
  for (const width of [750, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(() => play.locator("header").first().evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1)
  }
  await button(play, "Back").click()
  await expect(reader).toContainText("Night train")
})
