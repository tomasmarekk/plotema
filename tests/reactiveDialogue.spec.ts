import { expect, type Locator, type Page } from "@playwright/test"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { makeBlock, makeProject, type Project } from "../src/model"
import type { Rehearsal } from "../src/responseDeskModel"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

const desk = (page: Page) => page.getByRole("dialog", { name: "Reactive dialogue", exact: true })
const delivery = (page: Page) => page.getByRole("dialog", { name: "Export responses", exact: true })
const hello = "Welcome to the gallery."
const repeat = "Your ticket is still valid."
const fallback = "Please wait here."
const localized = "Welcome to the exhibition."
const draft = "Your pass is still valid."

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page, missing = true, earlier = false) {
  const project = makeProject("Gallery", "Private scene title")
  project.characters = [{ id: "host", name: "Lee", description: "Private biography", color: "#84cebe" }]
  project.variables = [
    { id: "open", name: "Gate open", kind: "switch", description: "Private variable notes", initial: 0 },
    { id: "hidden", name: "Private score", kind: "switch", description: "", initial: 0 },
  ]
  const scene = project.scenes[0]
  scene.status = "final"
  scene.notes = "Private scene notes"
  scene.blocks = [
    {
      ...makeBlock("dialogue", hello, "host"),
      id: "hello",
      meta: {
        direction: "Private performance notes",
        translations: { "en-GB": { text: localized, status: "final" } },
      },
    },
    {
      ...makeBlock("dialogue", repeat, "host"),
      id: "repeat",
      meta: { translations: { "EN-gb": { text: draft, status: "review" } } },
    },
    { ...makeBlock("dialogue", fallback, "host"), id: "fallback" },
    makeBlock("dialogue", "Private unlinked line.", "host"),
  ]
  project.responses = [
    {
      id: "gate",
      key: "Gallery.Enter",
      description: "Private event description",
      cooldownMs: 2000,
      policy: "ordered",
      variants: [
        {
          id: "welcome",
          lineIds: ["hello"],
          priority: 10,
          once: true,
          cooldownMs: 0,
          logic: { mode: "all", tests: [], effects: [{ variable: "open", op: "set", value: 1 }] },
        },
        {
          id: "return",
          lineIds: ["repeat"],
          priority: 5,
          once: false,
          cooldownMs: 8000,
          logic: { mode: "all", tests: [{ variable: "open", op: "eq", value: 1 }], effects: [] },
        },
        { id: "wait", lineIds: ["fallback"], priority: 0, once: false, cooldownMs: 0 },
      ],
    },
    {
      id: "lost",
      key: "Gallery.Exit",
      description: "Private second event",
      cooldownMs: 0,
      policy: "rotate",
      variants: [
        {
          id: "exit",
          lineIds: missing ? ["gone"] : ["repeat", "hello"],
          priority: 0,
          once: false,
          cooldownMs: 0,
        },
      ],
    },
  ]
  if (earlier) {
    const draft = structuredClone(project)
    draft.scenes[0].blocks[0].text = "Earlier wording"
    project.revision = (await request(page, "save", { project: draft })).revision
  }
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".script-pane #b-hello")).toHaveValue(hello)
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Reactive dialogue", exact: true }).click()
  await expect(desk(page)).toBeVisible()
  return {
    saved,
    unchanged: async () => {
      const current = await request(page, "get", { id: saved.id })
      expect(current.revision).toBe(saved.revision)
      expect(current.responses).toEqual(saved.responses)
      expect(current.variables).toEqual(saved.variables)
      expect(current.scenes).toEqual(saved.scenes)
    },
  }
}

async function choose(page: Page, label: string, value: string) {
  await delivery(page)
    .getByRole("button", { name: new RegExp(label + "$") })
    .click()
  await page.getByRole("option", { name: value, exact: true }).click()
}

async function download(page: Page, label: string) {
  const event = page.waitForEvent("download")
  await button(delivery(page), label).click()
  const download = await event
  expect(download.suggestedFilename()).toMatch(/\.json$/i)
  const bytes = await readFile(await download.path())
  if (label === "Save response bank") {
    const hash = createHash("sha256").update(bytes).digest("hex")
    await expect(delivery(page).locator(".rsd-hash code")).toHaveText(hash)
  }
  return JSON.parse(bytes.toString("utf8"))
}

async function fire(form: Locator, wait?: string) {
  if (wait !== undefined) await form.getByLabel("Wait (seconds)", { exact: true }).fill(wait)
  const result = form
    .page()
    .waitForResponse(
      (response) =>
        response.url().endsWith("/api/call") &&
        response.request().postDataJSON()?.action === "responseRehearse",
    )
  await button(form, "Fire event").click()
  const response = await result
  expect(response.status()).toBe(200)
  return (await response.json()) as Rehearsal
}

test("rehearse a one-time greeting, cooldown and fallback without editing the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { unchanged } = await open(page)
  await button(desk(page), "Rehearse").click()
  const form = page.getByRole("dialog").last()
  const played = form.locator("section.rs-played")
  const history = form.locator("section.rs-history")
  const candidates = form.locator(".rs-candidates .rs-candidate")
  const first = await fire(form)
  expect(first.decision.selected).toBe("welcome")
  expect(first.decision.candidates[1]).toMatchObject({ reason: "condition", failed: [0] })
  expect(first.before).toEqual({ open: 0 })
  expect(first.values).toEqual({ open: 1 })
  await expect(played).toContainText(hello)
  await expect(candidates).toContainText(["Conditions not met"])
  const quiet = await fire(form, "1")
  expect(quiet.decision.selected).toBeNull()
  expect(quiet.decision.candidates[0]).toMatchObject({ reason: "eventCooldown", remainingMs: 1000 })
  await expect(played).toContainText("No response")
  await expect(candidates).toContainText(["Event cooling down"])
  const next = await fire(form, "1")
  expect(next.decision.selected).toBe("return")
  expect(next.decision.candidates[0]).toMatchObject({ reason: "once", uses: 1 })
  await expect(played).toContainText(repeat)
  await expect(candidates).toContainText(["Already played"])
  const last = await fire(form, "2")
  expect(last.decision.candidates[1]).toMatchObject({ reason: "cooldown", remainingMs: 6000 })
  expect(last.history.map((step) => step.selected)).toEqual(["welcome", null, "return", "wait"])
  await expect(played).toContainText(fallback)
  await expect(candidates).toContainText(["Response cooling down"])
  await expect(history).toContainText(hello)
  await expect(history).toContainText(fallback)

  await button(form, "Undo last event").click()
  await expect(played).toContainText(repeat)
  await expect(history).not.toContainText(fallback)
  const afterUndo = await fire(form, "8")
  expect(afterUndo.history.map((step) => step.selected)).toEqual(["welcome", null, "return", "return"])
  await button(form, "Reset session").click()
  await expect(button(form, "Undo last event")).toBeDisabled()
  const reset = await fire(form)
  expect(reset.before).toEqual(first.before)
  expect(reset.decision).toEqual(first.decision)
  expect(reset.history).toHaveLength(1)
  await expect(played).toContainText(hello)
  await expect(history).not.toContainText(repeat)
  await unchanged()
})

test("export only the selected event and recheck all events, approvals and fallback", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, unchanged } = await open(page)
  await button(desk(page), "Export responses").click()
  const dialog = delivery(page)
  const save = button(dialog, "Save response bank")
  await expect(dialog.locator(".rsd-event")).toHaveText("Gallery.Enter")
  await expect(save).toBeEnabled()
  const source = await download(page, "Save response bank")
  const current = saved.responses![0]
  expect(source).toEqual({
    format: "plotema-responses-1",
    projectId: saved.id,
    revision: saved.revision,
    locale: "",
    variables: [{ id: "open", name: "Gate open", kind: "switch", initial: 0 }],
    events: [
      {
        id: current.id,
        key: current.key,
        policy: current.policy,
        cooldownMs: current.cooldownMs,
        variants: current.variants,
      },
    ],
    lines: [
      { id: "hello", speaker: "host", name: "Lee", text: hello },
      { id: "repeat", speaker: "host", name: "Lee", text: repeat },
      { id: "fallback", speaker: "host", name: "Lee", text: fallback },
    ],
  })

  await choose(page, "Export scope", "All events")
  await expect(dialog.locator(".rsd-issue")).toContainText("Source line missing")
  await expect(dialog.locator(".rsd-issue")).toContainText("Gallery.Exit")
  await expect(save).toBeDisabled()
  await choose(page, "Export scope", "Current event")
  await expect(save).toBeEnabled()
  await choose(page, "Language", "en-gb")
  await expect(dialog.locator(".rsd-issue strong")).toHaveText([
    "Translation needs approval",
    "Missing translation",
  ])
  await expect(save).toBeDisabled()
  await dialog.getByRole("checkbox", { name: "Fall back to source text" }).press("Space")
  await expect(save).toBeEnabled()
  expect(await download(page, "Save build settings")).toEqual({
    eventIds: ["gate"],
    locale: "en-gb",
    requireFinal: true,
    allowFallback: true,
  })
  const translated = await download(page, "Save response bank")
  expect(translated).toEqual({
    ...source,
    locale: "en-gb",
    lines: [{ ...source.lines[0], text: localized }, source.lines[1], source.lines[2]],
  })
  await dialog.getByRole("checkbox", { name: "Require approved dialogue and translations" }).press("Space")
  await expect(dialog.locator(".rsd-issue strong")).toHaveText(["Missing translation"])
  const unapproved = await download(page, "Save response bank")
  expect(unapproved.lines[1].text).toBe(draft)
  await unchanged()
})

test("the complete bank keeps exchange order and emits each linked line once", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { unchanged } = await open(page, false)
  await button(desk(page), "Export responses").click()
  await choose(page, "Export scope", "All events")
  await expect(delivery(page).locator(".rsd-event")).toHaveText("Gallery")
  const bank = await download(page, "Save response bank")
  expect(bank.events.map((event: { key: string }) => event.key)).toEqual(["Gallery.Enter", "Gallery.Exit"])
  expect(bank.events[1].variants[0].lineIds).toEqual(["repeat", "hello"])
  expect(bank.lines.map((line: { text: string }) => line.text)).toEqual([hello, repeat, fallback])
  expect(JSON.stringify(bank)).not.toContain("Private")
  await unchanged()
})

const sequence = (page: Page) => page.getByRole("dialog", { name: "Event sequence", exact: true })
const recorded = {
  seed: 0,
  steps: [
    { key: "Gallery.Enter", atMs: 0, values: {} },
    { key: "Gallery.Exit", atMs: 500, values: {} },
    { key: "gallery.enter", atMs: 800, values: { open: 0 } },
    { key: "Gallery.Enter", atMs: 2000, values: {} },
  ],
}
async function loadTrace(form: Locator, trace: unknown) {
  await form.locator('input[type="file"]').setInputFiles({
    name: "session.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(trace)),
  })
}
async function traceFile(page: Page) {
  const pending = page.waitForEvent("download")
  await button(sequence(page), "Save trace").click()
  const content = await readFile(await (await pending).path(), "utf8")
  return JSON.parse(content)
}
test("replay host calls across events, revise an earlier input and export only the trace", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { unchanged } = await open(page, false)
  await button(desk(page), "Event sequence").click()
  const form = sequence(page)
  const rows = form.locator(".rb-row")
  const played = form.locator(".rs-played")
  await loadTrace(form, recorded)
  await expect(rows).toHaveCount(4)
  await expect(played).toContainText(fallback)
  await button(form, "Previous entry").click()
  await expect(played).toContainText("No response")
  await button(form, "Next entry").click()
  await expect(played).toContainText(fallback)
  expect(await traceFile(page)).toEqual(recorded)
  const search = form.getByLabel("Filter events and replies")
  await search.fill("Welcome to the gallery")
  // The matching words are the second line in the exit response.
  await expect(rows).toHaveCount(2)
  await expect(rows.last()).toContainText("Gallery.Exit")
  await search.fill("")
  await expect(rows).toHaveCount(4)
  await page.setViewportSize({ width: 320, height: 745 })
  await button(form.locator(".rb-tabs"), "Session history").click()
  await expect
    .poll(() =>
      form
        .locator(".rb-list")
        .evaluate((list) =>
          [...list.querySelectorAll(".rb-row")].every(
            (row) => Math.abs(row.getBoundingClientRect().width - list.clientWidth) <= 1,
          ),
        ),
    )
    .toBe(true)
  await page.setViewportSize({ width: 1440, height: 900 })
  await rows.nth(1).click()
  await expect(played).toContainText(repeat)
  await expect(played).toContainText(hello)
  await rows.nth(2).click()
  await expect(played).toContainText("No response")
  await expect(form.locator(".rs-candidates")).toContainText("Event cooling down")
  await expect(form.locator(".rb-overrides")).toContainText("Gate open")
  await button(form, "Edit call").click()
  await expect(form.getByLabel("Wait (seconds)", { exact: true })).toHaveValue("0.3")
  await button(form, "Clear · Gate open").click()
  await button(form, "Replay changes").click()
  await expect(form.locator(".rb-change")).toHaveCount(1)
  await form
    .locator(".rb-scopes")
    .getByRole("button", { name: /Changed/ })
    .click()
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  await expect(played).toContainText(repeat)
  await expect(form.locator(".rb-prior")).toContainText(fallback)
  const edited = structuredClone(recorded)
  edited.steps[2].values = {}
  expect(await traceFile(page)).toEqual(edited)
  await button(form, "Undo").click()
  await expect(rows).toHaveCount(4)
  expect(await traceFile(page)).toEqual(recorded)
  await loadTrace(form, {
    seed: 0,
    steps: [recorded.steps[0], { key: "Unknown.Key", atMs: 1000, values: {} }],
  })
  await expect(form.getByRole("alert")).toContainText("#2")
  await expect(rows).toHaveCount(4)
  expect(await traceFile(page)).toEqual(recorded)
  await unchanged()
})

test("extend an isolated rehearsal, change the event and restore the trace after inspecting a reply", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { unchanged } = await open(page, false)
  await button(desk(page), "Rehearse").click()
  await fire(desk(page))
  await button(desk(page), "Continue in sequence").click()
  const form = sequence(page)
  const rows = form.locator(".rb-row")
  await expect(rows).toHaveCount(1)
  const event = form.getByRole("combobox", { name: "Event key" })
  await event.fill("Exit")
  await page.getByRole("option", { name: /Gallery.Exit/ }).click()
  await form.getByLabel("Wait (seconds)", { exact: true }).fill("0.75")
  await button(form, "Fire event").click()
  await expect(rows).toHaveCount(2)
  await expect(form.locator(".rs-played")).toContainText(repeat)
  await form.locator(".rs-candidate button").first().click()
  await expect(form).toHaveCount(0)
  await expect(desk(page).locator(".rs-focus")).toContainText(repeat)
  await button(desk(page), "Event sequence").click()
  await expect(rows).toHaveCount(2)
  await rows.first().click()
  await button(form, "Edit call").click()
  await form.getByLabel("Wait (seconds)", { exact: true }).fill("1.25")
  await button(form, "Replay changes").click()
  await expect(rows.last()).toContainText("2s")
  await button(form, "Remove call").click()
  await expect(rows).toHaveCount(1)
  expect((await traceFile(page)).steps).toEqual([{ key: "Gallery.Exit", atMs: 2000, values: {} }])
  await unchanged()
})

const checks = (page: Page) => page.getByRole("dialog", { name: "Dialogue tests", exact: true })
const topDialog = (page: Page) => page.getByRole("dialog").last()
async function saveTest(page: Page, name: string) {
  await button(sequence(page), "Save as test").click()
  const popup = topDialog(page)
  await popup.getByRole("textbox", { name: "Test name" }).fill(name)
  await button(popup, "Save test").click()
  await expect(sequence(page).locator(".rc-saved")).toContainText(name)
}

test("compare the full recorded exchange after a line edit and accept only the reviewed baseline", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  const { saved, unchanged } = await open(page, false)
  await button(desk(page), "Event sequence").click()
  await loadTrace(sequence(page), recorded)
  await saveTest(page, "Evening visitors")
  await button(sequence(page), "Close").click()
  await button(desk(page), "Close").click()
  await unchanged()
  const replacement = "Welcome back to our new exhibition."
  await page.locator(".script-pane #b-hello").fill(replacement)
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Reactive dialogue", exact: true }).click()
  await button(desk(page), "Dialogue tests").click()
  const dialog = checks(page)
  await expect(dialog.locator(".rc-entry")).toContainText("Evening visitors")
  await button(dialog, "Run test").click()
  const rows = dialog.locator(".rc-steps > button")
  await expect(rows).toHaveCount(2)
  await rows.nth(1).click()
  const pair = dialog.locator(".rc-comparison .rc-pair")
  await expect(pair.locator(".rc-line p")).toHaveText([repeat, hello, repeat, replacement])
  await expect(pair.locator('.rc-line[data-different="true"] p')).toHaveText([hello, replacement])
  await expect(pair.locator(".rc-line mark")).toHaveText(["the gallery", "back ", "our new exhibition"])
  await button(dialog, "Inspect in sequence").click()
  await expect(sequence(page).locator('.rb-row[aria-pressed="true"]')).toContainText("Gallery.Exit")
  expect(await traceFile(page)).toEqual(recorded)
  await button(sequence(page), "Close").click()
  await button(desk(page), "Dialogue tests").click()
  await button(dialog, "Run test").click()
  await button(dialog, "Accept new result").click()
  await button(topDialog(page), "Cancel").click()
  await expect(rows).toHaveCount(2)
  await rows.nth(1).click()
  await button(pair, "Open source line · 2").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(page.locator(".script-pane #b-hello")).toHaveValue(replacement)
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Reactive dialogue", exact: true }).click()
  await button(desk(page), "Dialogue tests").click()
  await button(dialog, "Run test").click()
  await button(dialog, "Accept new result").click()
  await button(topDialog(page), "Accept new result").click()
  await expect(dialog.locator(".rc-result")).toContainText("Passed")
  await button(dialog, "Refresh tests").click()
  await expect(dialog.locator(".rc-result")).toContainText("Not run")
  await button(dialog, "Run test").click()
  await expect(dialog.locator(".rc-result")).toContainText("Passed")
  await button(dialog, "Export suite").click()
  const pending = page.waitForEvent("download")
  await button(topDialog(page), "Export suite").click()
  const raw = await readFile(await (await pending).path(), "utf8")
  const suite = JSON.parse(raw)
  expect(suite.format).toBe("plotema-response-tests-1")
  expect(suite.tests[0].trace).toEqual(recorded)
  expect(suite.tests[0].expected.rows.map((r: { response: string }) => r.response)).toEqual([
    "welcome",
    "exit",
    "",
    "wait",
  ])
  for (const token of [hello, replacement, repeat, "Private", users.editor.displayName])
    expect(raw).not.toContain(token)
  const latest = await request(page, "get", { id: saved.id })
  expect(latest.scenes[0].blocks[0].text).toBe(replacement)
  expect(latest.revision).toBe(suite.tests[0].revision)
})

test("manage shared dialogue tests in a narrow window and keep a blocked recording recoverable", async ({
  page,
  signIn,
}) => {
  test.setTimeout(60000)
  await signIn(page, "editor")
  await open(page, false)
  await button(desk(page), "Event sequence").click()
  await loadTrace(sequence(page), recorded)
  await saveTest(page, "Arrival and exit")
  await loadTrace(sequence(page), { seed: 123, steps: [recorded.steps[0]] })
  await expect(sequence(page).locator(".rb-row")).toHaveCount(1)
  await saveTest(page, "Arrival only")
  await button(sequence(page), "Close").click()
  await desk(page).locator(".rs-event-list").getByText("Gallery.Exit", { exact: true }).click()
  await button(desk(page), "Event settings").click()
  const popup = topDialog(page)
  await popup.getByLabel("Event key", { exact: true }).fill("Gallery.Departure")
  await button(popup, "Save").click()
  await page.setViewportSize({ width: 320, height: 740 })
  await button(desk(page), "Dialogue tests").click()
  const dialog = checks(page)
  await expect(dialog.locator(".rc-entry")).toHaveCount(2)
  await dialog.getByRole("button", { name: /Run all/ }).click()
  await expect(dialog.locator(".rc-entry .rc-status")).toHaveText(["Cannot replay", "Passed"])
  await dialog
    .getByRole("button", { name: /Cannot replay/ })
    .first()
    .click()
  await expect(dialog.locator(".rc-entry")).toHaveCount(1)
  await dialog.locator(".rc-entry").click()
  await expect(dialog.locator(".rc-problem")).toContainText("#2 · Gallery.Exit")
  await expect(button(dialog, "Accept new result")).toHaveCount(0)
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const pending = page.waitForEvent("download")
  await button(dialog, "Save trace").click()
  expect(JSON.parse(await readFile(await (await pending).path(), "utf8"))).toEqual(recorded)
  await button(dialog, "Rename").click()
  await popup.getByRole("textbox", { name: "Test name" }).fill("Deprecated exit key")
  await button(popup, "Save").click()
  await expect(dialog.locator(".rc-heading h2")).toHaveText("Deprecated exit key")
  await button(dialog, "Delete test").click()
  await button(popup, "Delete test").click()
  await expect(dialog.locator(".rc-entry")).toHaveCount(0)
  await dialog.getByRole("button", { name: /^All/ }).click()
  await expect(dialog.locator(".rc-entry")).toContainText("Arrival only")
})

const captureDialog = (page: Page) => page.getByRole("dialog", { name: "Game capture", exact: true })

function captureLines(projectId: string) {
  const hash = (text: string) => createHash("sha256").update(text).digest("hex")
  const dialogue = (id: string, text: string) =>
    hash(hash(JSON.stringify({ id, speaker: "host", name: "Lee", text })))
  const row = (step: number, atMs: number, response: string, digest: string, effects: object) => ({
    step,
    input: { key: "Gallery.Enter", atMs, values: {} },
    outcome: { event: "gate", response, dialogue: digest, effects },
  })
  return [
    { format: "plotema-live-1", projectId, revision: 1, locale: "", sha256: hash("bank"), seed: 42 },
    row(0, 0, "welcome", dialogue("hello", "Earlier wording"), { open: 1 }),
    row(1, 200, "", "", {}),
    row(2, 2200, "return", dialogue("repeat", repeat), {}),
    { end: 3, reason: "finished" },
  ].map((line) => JSON.stringify(line) + "\n")
}

test("game capture compares a snapshot, identifies edits and opens the exact event", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, unchanged } = await open(page, false, true)
  await button(desk(page), "Game capture").click()
  const form = captureDialog(page)
  const upload = (text: string) =>
    form.locator("input[type=file]").setInputFiles({
      name: "run.plotema-live",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(text),
    })
  await upload(captureLines("other").join(""))
  await expect(form.getByRole("alert")).toContainText("another project")
  await upload(captureLines(saved.id).join(""))
  await expect(form.locator(".gl-row")).toHaveCount(3)
  await expect(form.locator(".gl-status")).toContainText("Finished")
  await expect(form.locator(".gl-line")).toContainText(repeat)
  for (const width of [1440, 870, 760, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await expect
      .poll(() =>
        form.evaluate((node) =>
          [node, ...node.querySelectorAll(".modal__header, .gl-tabs, .gl-list, .gl-detail, .gl-row")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
      )
      .toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await form.getByRole("button", { name: /Changed 1/ }).click()
  await expect(form.locator(".gl-row")).toHaveCount(1)
  await expect(form.locator(".gl-detail")).toContainText("Line or speaker changed")
  await expect(form.locator(".rc-pair > div").first()).toContainText("Earlier wording")
  await expect(form.locator(".rc-pair > div").last()).toContainText(hello)
  await expect(form.locator(".rc-pair mark").first()).toBeVisible()
  await form.getByRole("button", { name: /No response 1/ }).click()
  await expect(form.locator(".gl-compare")).toContainText("No response")
  await button(form, "Inspect in sequence").click()
  await expect(sequence(page).locator(".rb-row")).toHaveCount(3)
  await expect(sequence(page).locator(".rb-row").nth(1)).toHaveAttribute("aria-pressed", "true")
  await unchanged()
})

test("game capture follows complete records, pauses, holds selection and rejects replacement", async ({
  page,
  signIn,
}) => {
  let contents = ""
  let reads = 0
  await page.exposeFunction("readRecording", () => {
    reads++
    return contents
  })
  await page.addInitScript(() => {
    const name = "run.plotema-live"
    const host = window as Window & { readRecording?: () => Promise<string> }
    Object.defineProperty(window, "showOpenFilePicker", {
      value: async () => [{ name, getFile: async () => new File([await host.readRecording!()], name) }],
    })
  })
  await signIn(page, "editor")
  const { saved, unchanged } = await open(page, false)
  const lines = captureLines(saved.id)
  contents = lines[0] + lines[1] + lines[2].slice(0, 10)
  await button(desk(page), "Game capture").click()
  const form = captureDialog(page)
  await button(form, "Watch file").click()
  const rows = form.locator(".gl-row")
  await expect(rows).toHaveCount(1)
  await button(form, "Pause").click()
  await expect(form.locator(".gl-status")).toContainText("Paused")
  contents = lines.slice(0, 3).join("")
  const before = reads
  await page.waitForTimeout(1050)
  expect(reads).toBe(before)
  await expect(rows).toHaveCount(1)
  await button(form, "Resume watching").click()
  await expect(rows).toHaveCount(2)
  await rows.first().click()
  contents += lines[3]
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true")
  await button(form, "Follow latest").click()
  await expect(rows.last()).toHaveAttribute("aria-pressed", "true")
  contents = contents.replace('"seed":42', '"seed":112') + lines[4]
  await expect(form.getByRole("alert")).toContainText("changed unexpectedly")
  await expect(rows).toHaveCount(3)
  await button(form, "Close").click()
  await unchanged()
})
