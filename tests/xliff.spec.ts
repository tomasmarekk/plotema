import { readFile } from "node:fs/promises"
import { expect, type Locator, type Page } from "@playwright/test"
import { makeChoice, makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function desk(page: Page, prepare?: (project: Project) => void) {
  const { origin } = new URL(page.url())
  async function request(action: "save" | "get", payload: object): Promise<Project> {
    const response = await page.request.post(origin + "/api/call", {
      headers: { Origin: origin },
      data: { username: users.editor.username, action, payload },
    })
    expect(response.status(), action).toBe(200)
    return response.json()
  }
  const project = makeProject("The relay", "Receiver room")
  const [office] = project.scenes
  office.notes = "Keep the identity hidden."
  office.blocks = [
    {
      id: "signal",
      kind: "action",
      speaker: "",
      text: "A signal.",
      meta: { translations: { FR: { text: "Une alarme.", status: "final" } } },
    },
  ]
  office.choices = [{ ...makeChoice(office.id, "Answer"), id: "call" }]
  // Journal and screenplay IDs can legally overlap.
  project.objectives = [
    {
      id: "signal",
      title: "Find the ship",
      published: true,
      notes: "Keep hidden",
      stages: [
        {
          id: "call",
          title: "Internal stage",
          text: "Reply with the code.",
          notes: "",
          mode: "all",
          requires: [],
          outcome: "active",
        },
      ],
    },
    { id: "private", title: "Secret objective", notes: "", published: false, stages: [] },
  ]
  prepare?.(project)
  const original = await request("save", { project })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await expect(page.locator(".scene-title")).toHaveText("Receiver room")
  await page.keyboard.press("Control+g")
  const field = page.getByRole("dialog").getByRole("textbox", { name: "Go to" })
  await field.fill("Localization")
  await field.press("Enter")
  await expect(button(page, "Export XLIFF")).toBeVisible()
  return { original, read: () => request("get", { id: original.id }) }
}

async function download(page: Page, dialog: Locator) {
  const saved = page.waitForEvent("download")
  await button(dialog, "Export").click()
  const file = await saved
  expect(file.suggestedFilename()).toMatch(/\.xlf$/)
  const result = await readFile(await file.path(), "utf8")
  await expect(dialog).toHaveCount(0)
  return result
}

async function upload(dialog: Locator, xml: string) {
  await dialog.getByLabel("Choose file").setInputFiles({
    name: "delivery.xliff",
    mimeType: "application/xliff+xml",
    buffer: Buffer.from(xml),
  })
}

test("count new pickups across XLIFF pages and filters in Full and replace only one recorded translation", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "editor")
  const { original, read } = await desk(page, (project) => {
    project.characters = [{ id: "operator", name: "Rae", color: "#5282ff", description: "" }]
    const [office] = project.scenes
    office.blocks = Array.from({ length: 11 }, (_, i): (typeof office.blocks)[number] => ({
      id: i ? "line-" + (i + 1) : "signal",
      kind: "dialogue",
      speaker: "operator",
      text: "Channel " + (i + 1) + ".",
      meta: {
        voice: "recorded",
        translations: {
          FR: { text: "Canal " + (i + 1) + ".", status: "final" },
          it: { text: "Canale " + (i + 1) + ".", status: "final" },
        },
        voiceTracks: { fr: { voice: "recorded" }, it: { voice: "recorded" } },
      },
    }))
  })
  await button(page, "Export XLIFF").click()
  const xml = await download(page, page.getByRole("dialog", { name: "Export XLIFF" }))
  await button(page, "Import XLIFF").click()
  const dialog = page.getByRole("dialog", { name: "Import XLIFF" })
  await upload(dialog, xml
    .replace("<target>Canal 1.</target>", "<target>Premier canal.</target>")
    .replace("<target>Canal 11.</target>", "<target>Onzième canal.</target>"))
  const count = dialog.locator(".xlf-pickups")
  const warnings = dialog.locator("article.xlf-item .translation-voice").filter({ hasText: "Pickup on save" })
  const line = (id: string) => dialog.getByRole("checkbox", { name: "Line · " + id + " · Pickup on save", exact: true })
  const first = line("signal")
  const last = line("line-11")
  await expect(dialog).toContainText("Translation units · 0 / 14")
  await expect(count).toHaveCount(0)
  await expect(first).not.toBeChecked()
  await expect(warnings).toHaveCount(1)
  await first.press("Space")
  await expect(count).toContainText("New pickups · 1")
  await button(dialog, "Translation units · 11–14").click()
  await expect(last).not.toBeChecked()
  await expect(warnings).toHaveCount(1)
  await last.press("Space")
  await expect(count).toContainText("New pickups · 2")
  const filter = async (name: string) => {
    await button(dialog, "Filter").click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  await filter("Unchanged · 9")
  await expect(warnings).toHaveCount(0)
  await expect(count).toContainText("New pickups · 2")
  await filter("Replace existing · 2")
  await expect(first).toBeChecked()
  await expect(last).toBeChecked()
  await first.press("Space")
  await expect(warnings).toHaveCount(2)
  await expect(count).toContainText("New pickups · 1")
  await expect(dialog).toContainText("Translation units · 1 / 14")
  const out = process.env.PLOTEMA_PAGE_SHOTS
  if (out) await page.screenshot({ path: out + "/xliff-full-pickups-" + browserName + ".png" })
  await button(dialog, "Import drafts").click()
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBe(original.revision + 1)
  const expected = structuredClone(original.scenes)
  const changed = expected[0].blocks[10].meta!
  changed.translations!.FR = { text: "Onzième canal.", status: "draft" }
  changed.voiceTracks!.fr.voice = "pickup"
  const saved = await read()
  expect(saved.scenes).toEqual(expected)
  expect(saved.objectives).toEqual(original.objectives)
})

test("return one XLIFF file, review existing translations explicitly, and undo the import as one edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await desk(page)
  await button(page, "Export XLIFF").click()
  const form = page.getByRole("dialog", { name: "Export XLIFF" })
  await expect(form).toContainText("Private units excluded · 1")
  await expect(form).toContainText("Translation units · 4")
  await form.getByLabel("Source language").fill("fr")
  await expect(button(form, "Export")).toBeDisabled()
  await form.getByLabel("Source language").fill("en")
  const xml = await download(page, form)
  expect(xml).not.toContain("<notes>")
  expect(xml).not.toContain("Secret objective")
  const translated = xml
    .replaceAll('state="initial"', 'state="final"')
    .replace("<target>Une alarme.</target>", "<target>Un signal.</target>")
    .replace("<source>Answer</source><target></target>", "<source>Answer</source><target>Répondre</target>")
    .replace(
      "<source>Reply with the code.</source><target></target>",
      "<source>Reply with the code.</source><target>Donnez le code.</target>",
    )
  await button(page, "Import XLIFF").click()
  const preview = page.getByRole("dialog", { name: "Import XLIFF" })
  await upload(preview, translated)
  await expect(preview).toContainText("Translation units · 2 / 4")
  const replacement = preview.getByRole("checkbox", { name: "Line · signal" })
  await expect(replacement).not.toBeChecked()
  await expect(preview).toContainText("Une alarme.")
  await expect(preview).toContainText("Un signal.")
  await button(preview, "Clear").click()
  await expect(button(preview, "Import drafts")).toBeDisabled()
  await button(preview, "Select all new translations").click()
  await expect(replacement).not.toBeChecked()
  await replacement.press("Space")
  await expect(preview).toContainText("Translation units · 3 / 4")
  await button(preview, "Import drafts").click()
  await expect(preview).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).revision).toBeGreaterThan(original.revision)
  const result = await read()
  expect(result.scenes[0].blocks[0].meta?.translations).toEqual({
    FR: { text: "Un signal.", status: "draft" },
  })
  expect(result.scenes[0].choices[0].translations).toEqual({ FR: { text: "Répondre", status: "draft" } })
  expect(result.objectives![0].stages[0].translations).toEqual({
    FR: { text: "Donnez le code.", status: "draft" },
  })
  expect(result.objectives![0].translations).toBeUndefined()
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).scenes).toEqual(original.scenes)
  expect((await read()).objectives).toEqual(original.objectives)
})

test("opt in to context and unpublished units separately, reject a different file and skip stale source", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, read } = await desk(page)
  await button(page, "Export XLIFF").click()
  const form = page.getByRole("dialog", { name: "Export XLIFF" })
  await form.getByRole("checkbox", { name: "Include context notes" }).press("Space")
  await form
    .getByRole("checkbox", { name: "Include unpublished objectives and journal entries" })
    .press("Space")
  await expect(form).toContainText("Private units shared with the recipient · 1")
  const xml = await download(page, form)
  expect(xml).toContain('<note category="Scene">Receiver room</note>')
  expect(xml).toContain("Secret objective")
  expect(xml).not.toContain("Keep hidden")
  expect(xml).not.toContain("Keep the identity hidden.")
  expect(xml).not.toContain("Internal stage")
  await button(page, "Import XLIFF").click()
  const preview = page.getByRole("dialog", { name: "Import XLIFF" })
  await upload(preview, xml.replace(/trgLang="[^"]+"/, 'trgLang="de"'))
  await expect(preview.getByRole("alert")).toBeVisible()
  await expect(button(preview, "Import drafts")).toBeDisabled()
  await upload(
    preview,
    xml.replace(
      "<source>Answer</source><target></target>",
      "<source>Reject</source><target>Refuser</target>",
    ),
  )
  await expect(preview).toContainText("Source or context changed")
  await expect(preview.getByRole("checkbox")).toHaveCount(0)
  await expect(button(preview, "Import drafts")).toBeDisabled()
  await button(preview, "Cancel").click()
  expect(await read()).toEqual(original)
})
