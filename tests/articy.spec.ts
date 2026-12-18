import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import type { Project, Summary } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1320, height: 810 },
})

const modal = (page: Page) => page.getByRole("dialog").last()

async function read<T>(page: Page, action: string, payload: object = {}): Promise<T> {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const story = {
  Project: {
    Name: "Last crossing",
    Guid: "ecbe0c4e-a472-4bf7-9e39-96926e1c9fab",
  },
  Packages: [
    {
      Name: "North harbour",
      Models: [
        {
          Type: "Entity",
          Properties: {
            Id: "0xa",
            DisplayName: "Evelyn",
            Text: "Harbour master",
          },
        },
        {
          Type: "Entity",
          Properties: { Id: "0xb", DisplayName: "Noah", Text: "Passenger" },
        },
        {
          Type: "DialogueFragment",
          Properties: {
            Id: "0x1",
            DisplayName: "At the turnstiles",
            TechnicalName: "Pier_01",
            Speaker: "0xa",
            Text: "Where are you headed this late?",
            StageDirections: "She lowers the lantern.",
            OutputPins: [
              {
                Id: "0x11",
                Connections: [{ Target: "0x2" }, { Target: "0x3" }, { Target: "0x4", TargetPin: "0x41" }],
              },
            ],
          },
        },
        {
          Type: "DialogueFragment",
          Properties: {
            Id: "0x2",
            DisplayName: "One more trip",
            Speaker: "0xb",
            MenuText: "Tell her about the island",
            Text: "I promised to bring him home.",
            OutputPins: [{ Id: "0x21", Connections: [{ Target: "0x5" }] }],
          },
        },
        {
          Type: "DialogueFragment",
          Properties: {
            Id: "0x3",
            DisplayName: "Back to town",
            Speaker: "0xb",
            MenuText: "Walk away",
            Text: "It can wait until the morning.",
          },
        },
        {
          Type: "DialogueFragment",
          Properties: {
            Id: "0x4",
            DisplayName: "After hours",
            Speaker: "0xa",
            InputPins: [{ Id: "0x41", Text: "Gate.HasPass" }],
            Text: "The side gate is open.",
          },
        },
        {
          Type: "Hub",
          Properties: {
            Id: "0x5",
            DisplayName: "Departure",
            OutputPins: [{ Id: "0x51", Connections: [{ Target: "0x99" }] }],
          },
        },
        { Type: "Asset", Properties: { Id: "0x6" } },
      ],
    },
  ],
}
async function open(page: Page, source: object = story, name = "export.articy.json") {
  await button(page, "Import").click()
  const dialog = modal(page)
  await dialog.locator("input[type=file]").setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(source)),
  })
  await button(dialog, name.endsWith(".articy.json") ? "Continue" : "Import").click()
  return dialog
}
test("review an articy branch, change the start and save only the reviewed static routes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await open(page)
  const submit = button(dialog, "Import")
  const reader = dialog.locator("article")
  await expect(reader).toContainText("She lowers the lantern.")
  await expect(reader).toContainText("Evelyn")
  await expect(submit).toBeDisabled()
  await expect(dialog.getByRole("button", { name: "Unreachable · 1" })).toBeVisible()
  await button(reader, "After hours").click()
  await expect(reader).toContainText("Gate.HasPass")
  await expect(reader.locator(".ad-paths")).toHaveCount(0)
  await dialog.locator(".ad-origin").click()
  await reader.getByText("Tell her about the island").click()
  await expect(reader).toContainText("I promised to bring him home.")
  await button(dialog, "Set as start").click()
  await button(dialog, "Unreachable · 3").click()
  await expect(dialog.locator("nav .ox-item")).toHaveCount(3)
  await button(dialog, "Needs review · 3").click()
  const search = dialog.getByRole("textbox")
  await search.fill("Gate.HasPass")
  await expect(reader).toContainText("After hours")
  await expect(reader).toContainText("Script omitted")
  await dialog.getByText(/Continue without the flagged/).click()
  await expect(dialog.getByRole("checkbox")).toBeChecked()
  await expect(submit).toBeEnabled()
  await search.press("Enter")
  expect(await read(page, "list")).toEqual([])
  const note = page.waitForEvent("download")
  await button(dialog, "Download report").click()
  const file = await note
  const report = await readFile(await file.path(), "utf8")
  expect(report).toContain("Gate.HasPass")
  expect(report).toContain("0x99")
  await submit.click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  const projects = await read<Summary[]>(page, "list")
  expect(projects).toHaveLength(1)
  const project = await read<Project>(page, "get", { id: projects[0].id })
  expect(project.scenes).toHaveLength(5)
  expect(project.startSceneId).toBe(project.scenes[1].id)
  expect(project.scenes[0].choices.map((c) => c.label)).toEqual(["Tell her about the island", "Walk away"])
  expect(project.characters).toHaveLength(2)
  expect(JSON.stringify(project)).not.toContain("Gate.HasPass")
})
test("a localized JSON needs its dictionary and a failed or cancelled preview leaves the library alone", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await open(
    page,
    Object.assign({}, story, { Settings: { set_Localization: true } }),
    "flow.json",
  )
  await expect(dialog).toContainText("Missing keys")
  const books = dialog.locator("input[type=file]")
  await books.setInputFiles({
    name: "bad.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("bad"),
  })
  await expect(dialog.getByRole("alert")).toContainText("LocaID")
  await expect(button(dialog, "Import")).toBeDisabled()
  await button(dialog, "Back").click()
  await expect
    .poll(() => dialog.locator("input[type=file]").evaluate((e: HTMLInputElement) => e.files?.[0].name))
    .toBe("flow.json")
  await button(dialog, "Cancel").click()
  expect(await read(page, "list")).toEqual([])
})

test("compare a revised articy export and apply just one line without duplicating its speaker or routes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const initial = await read<{ project: Project }>(page, "articyRead", { text: JSON.stringify(story) })
  const p = await read<Project>(page, "save", { project: initial.project })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Compare draft", exact: true }).click()
  const dialog = modal(page)
  await button(dialog, "Continue").click()
  const original = story.Packages[0].Models[2].Properties.Text!
  const next = "Where have you been all night?"
  await dialog.locator("input[type=file]").setInputFiles({
    name: "revised.articy.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(story).replace(original, next)),
  })
  await button(dialog, "Continue").click()
  await dialog.getByText(/Continue without the flagged/).click()
  await button(dialog, "Compare").click()
  const ui = page.locator(".cd-desk")
  await ui.locator(".cd-item").filter({ hasText: next }).click()
  await button(ui, "Use incoming").click()
  await ui.getByRole("button", { name: /Review result/ }).click()
  await button(dialog, "Apply changes").click()
  await expect(ui).toHaveCount(0)
  const updated = await read<Project>(page, "get", { id: p.id })
  expect(updated.characters).toEqual(p.characters)
  const expected = structuredClone(p.scenes)
  expected[0].blocks[0].text = next
  expect(updated.scenes).toEqual(expected)
  expect(await read(page, "list")).toHaveLength(1)
})

test("find independent entry points in a narrow window without turning a guarded path into an entry", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await open(page, {
    ...story,
    Packages: [
      ...story.Packages,
      {
        Name: "Night",
        Models: [
          {
            Type: "Hub",
            Properties: {
              Id: "0x88",
              DisplayName: "Night crossing",
              OutputPins: [{ Id: "0x89", Connections: [{ Target: "0x5" }] }],
            },
          },
        ],
      },
    ],
  })
  await page.setViewportSize({ width: 390, height: 800 })
  await button(dialog, "Possible starts · 2").click()
  const choices = dialog.locator("nav .ox-item")
  await expect(choices).toHaveCount(2)
  await choices.filter({ hasText: "Night crossing" }).click()
  await button(dialog, "Set as start").click()
  await expect(dialog.locator(".ad-origin")).toContainText("Night crossing")
  await expect(button(dialog, "Unreachable · 4")).toBeVisible()
  const search = dialog.locator(".world-search")
  const gap = await search.evaluate((el) => {
    const input = el.querySelector("input")!
    return (
      input.getBoundingClientRect().left +
      parseFloat(getComputedStyle(input).paddingLeft) -
      el.querySelector("svg")!.getBoundingClientRect().right
    )
  })
  expect(gap).toBeGreaterThanOrEqual(3)
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(dialog, "Cancel").click()
  expect(await read(page, "list")).toEqual([])
})

const gate = {
  Project: { Name: "The night fare", Guid: "906fc51b-cd22-4b66-a90f-b8ff86248b58" },
  Settings: { set_UseScriptSupport: "True" },
  GlobalVariables: [
    {
      Namespace: "Fare",
      Variables: [
        { Variable: "Tokens", Type: "Integer", Value: "2" },
        { Variable: "Paid", Type: "Boolean", Value: "False" },
        { Variable: "Message", Type: "String", Value: "Not imported" },
      ],
    },
  ],
  Packages: [
    {
      Name: "Port",
      Models: [
        {
          Type: "DialogueFragment",
          Properties: {
            Id: "0x1",
            DisplayName: "Ticket desk",
            Text: "Have you paid?",
            OutputPins: [
              {
                Id: "0x11",
                Text: "Fare.Tokens -= 1; Fare.Paid = true;",
                Connections: [{ Label: "Hand over a token", TargetPin: "0x20" }],
              },
              { Id: "0x12", Connections: [{ Label: "Decline to pay", TargetPin: "0x20" }] },
            ],
          },
        },
        {
          Type: "Condition",
          Properties: {
            Id: "0x2",
            DisplayName: "Check the fare",
            Expression: "Fare.Paid && Fare.Tokens >= 0",
            InputPins: [{ Id: "0x20", Text: "Fare.Tokens >= 0" }],
            OutputPins: [
              { Id: "0x21", Connections: [{ Target: "0x3", Label: "Board the ferry" }] },
              { Id: "0x22", Connections: [{ Target: "0x4", Label: "Return to the pier" }] },
            ],
          },
        },
        {
          Type: "DialogueFragment",
          Properties: { Id: "0x3", DisplayName: "Aboard", Text: "The gangway lifts." },
        },
        {
          Type: "DialogueFragment",
          Properties: { Id: "0x4", DisplayName: "Waiting", Text: "The ferry departs without you." },
        },
      ],
    },
  ],
}
test("test both outcomes of imported rules before saving and keep only the declared supported state", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 1366, height: 840 })
  const dialog = await open(page, gate)
  const toggle = dialog.getByText("Convert supported articy rules")
  await expect(button(dialog, "Import")).toBeDisabled()
  await toggle.click()
  await expect(dialog).toContainText("Variables skipped · 1")
  await expect(dialog).toContainText("Fare.Message")
  await expect(dialog).not.toContainText("Not imported")
  await expect(button(dialog, "Test from start")).toBeInViewport({ ratio: 1 })
  await expect(button(dialog, "Download report")).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByText(/Continue without the flagged rules/)).toBeInViewport({ ratio: 1 })
  await button(dialog, "Variables · 2").click()
  await expect(dialog.locator(".ad-variables")).toContainText("Initial value · 2")
  await button(dialog, "Variables · 2").click()
  await button(dialog, "With rules · 2").click()
  await expect(dialog.locator(".ad-clause").first()).toContainText("Fare.Tokens")
  await button(dialog, "Test from start").click()
  const trial = page.locator(".ad-player")
  await button(trial, "Hand over a token").click()
  await expect(button(trial, "Return to the pier")).toHaveCount(0)
  await button(trial, "Board the ferry").click()
  await expect(trial).toContainText("The gangway lifts.")
  await button(trial, "Back").click()
  await expect(button(trial, "Board the ferry")).toBeVisible()
  await button(trial, "Restart").click()
  await button(trial, "Decline to pay").click()
  await expect(button(trial, "Board the ferry")).toHaveCount(0)
  await button(trial, "Return to the pier").click()
  await expect(trial).toContainText("The ferry departs without you.")
  await button(trial, "Back to preview").click()
  await expect(trial).toHaveCount(0)
  expect(await read(page, "list")).toEqual([])
  await expect(button(dialog, "Import")).toBeDisabled()
  await dialog.getByText(/Continue without the flagged rules/).click()
  await toggle.click()
  await expect(dialog.locator(".ad-clause")).toHaveCount(0)
  await expect(button(dialog, "Import")).toBeDisabled()
  await toggle.click()
  await dialog.getByText(/Continue without the flagged rules/).click()
  await button(dialog, "Import").click()
  await expect(page.locator(".workbench-bar")).toBeVisible()
  const projects = await read<Summary[]>(page, "list")
  const project = await read<Project>(page, "get", { id: projects[0].id })
  const [pay, decline] = project.scenes[0].choices
  const [board, returnToPier] = project.scenes[1].choices
  expect(project.variables?.map((v) => v.initial)).toEqual([2, 0])
  expect(JSON.stringify(project)).not.toContain("Fare.Message")
  for (const [step, outcome] of [
    [pay, board],
    [decline, returnToPier],
  ]) {
    const frame = await read<{ available: string[] }>(page, "play", { project, path: [step.id] })
    expect(frame.available).toEqual([outcome.id])
  }
})
