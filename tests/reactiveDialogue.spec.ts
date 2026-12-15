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

async function open(page: Page, missing = true) {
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
