import { expect, type Locator, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

const modal = (page: Page) => page.getByRole("dialog", { name: "Word review" })
const line = (page: Page, id: string) => page.locator(".script-pane #b-" + id)
const detail = (form: Locator) => form.locator(".wr-detail")
const row = (form: Locator, text: string) => form.locator(".wr-row").filter({ hasText: text })

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page) {
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Word review", exact: true }).click()
  await expect(modal(page)).toBeVisible()
}

async function exportCopy(page: Page) {
  const project = makeProject("Night train", "The platform")
  project.characters = [{ id: "sara", name: "Sara Hall", description: "", color: "#84cebe" }]
  const platform = project.scenes[0]
  platform.heading = "EXT. PLATFORM - NIGHT"
  platform.notes = "Keep the secret ending private."
  platform.blocks = [{ ...makeBlock("action", "The platform is empty."), id: "platform" }]
  const carriage = makeScene("The last carriage")
  carriage.heading = "INT. CARRIAGE - NIGHT"
  carriage.blocks = [
    {
      ...makeBlock("dialogue", "Our train is late.", "sara"),
      id: "arrival",
      meta: {
        status: "final",
        voice: "recorded",
        translations: { fr: { text: "Notre train est en retard.", status: "final" } },
      },
    },
    { ...makeBlock("action", "The guard nods."), id: "guard" },
    { ...makeBlock("action", "The doors close."), id: "doors" },
  ]
  platform.choices = [makeChoice(carriage.id, "Board without a ticket")]
  project.scenes.push(carriage, {
    ...makeScene("After midnight"),
    omitted: true,
    productionNumber: "03",
    blocks: [makeBlock("action", "The last passenger disappears.")],
  })
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(line(page, "platform")).toHaveValue("The platform is empty.")
  await open(page)
  const event = page.waitForEvent("download")
  await button(modal(page), "Save Word document").click()
  const download = await event
  expect(download.suggestedFilename()).toMatch(/\.docx$/i)
  return {
    file: await readFile(await download.path()),
    saved,
    current: () => request(page, "get", { id: saved.id }),
  }
}

// Edit the actual ZIP32 download, retaining every Word part and bookmark.
// The exporter writes DEFLATE streams with sizes in both sets of headers.
function returned(file: Buffer, edit: (xml: string) => string) {
  const end = file.length - 22
  expect(file.readUInt32LE(end)).toBe(0x06054b50)
  const directory = Buffer.from(file.subarray(file.readUInt32LE(end + 16)))
  const parts: Buffer[] = []
  let at = 0
  let offset = 0
  let changed = false
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    const local = directory.readUInt32LE(at + 42)
    const size = directory.readUInt32LE(at + 20)
    const length = directory.readUInt16LE(at + 28)
    const name = directory.toString("utf8", at + 46, at + 46 + length)
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
    const header = Buffer.from(file.subarray(local, start))
    let bytes = file.subarray(start, start + size)
    if (name === "word/document.xml") {
      const source = inflateRawSync(bytes).toString()
      const xml = edit(source)
      expect(xml).not.toBe(source)
      const updated = Buffer.from(xml)
      bytes = deflateRawSync(updated)
      header.writeUInt32LE(crc32(updated), 14)
      header.writeUInt32LE(bytes.length, 18)
      header.writeUInt32LE(updated.length, 22)
      header.copy(directory, at + 16, 14, 26)
      changed = true
    }
    parts.push(header, bytes)
    directory.writeUInt32LE(offset, at + 42)
    offset += header.length + bytes.length
    at += 46 + length + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)
  }
  expect(changed).toBe(true)
  directory.writeUInt32LE(offset, at + 16)
  return Buffer.concat([...parts, directory])
}

async function compare(page: Page, buffer: Buffer) {
  const form = modal(page)
  await form.getByRole("tab", { name: "Review returned edits" }).click()
  await form.getByLabel("Returned Word document", { exact: true }).setInputFiles({
    name: "Reading copy.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  })
  await button(form, "Compare wording").click()
  return form
}

async function apply(form: Locator) {
  await form.getByRole("button", { name: /Review selection/ }).click()
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await expect(form).toBeHidden()
}

test("read tracked wording, apply only selected paragraphs as one revision and undo together", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { file, saved, current } = await exportCopy(page)
  const copy = returned(file, (xml) => {
    expect(xml).toContain("INT. CARRIAGE - NIGHT")
    expect(xml).toContain("SARA HALL")
    expect(xml).not.toContain("Keep the secret ending")
    expect(xml).not.toContain("Board without a ticket")
    expect(xml).not.toContain("The last passenger disappears.")
    expect(xml).not.toContain("Notre train")
    return xml
      .replace(
        /<w:r><w:t[^>]*>Our train is late\.<\/w:t><\/w:r>/,
        '<w:del w:id="80" w:author="Reader"><w:r><w:delText>Our train is late.</w:delText></w:r></w:del>' +
          '<w:ins w:id="81" w:author="Reader"><w:r><w:t>We missed the last train.</w:t></w:r></w:ins>',
      )
      .replace("The guard nods.", "The guard turns away.")
      .replace("The doors close.", "The doors slam shut.")
  })
  const form = await compare(page, copy)
  await expect(form.locator(".wr-row")).toHaveCount(3)
  const dialogue = row(form, "We missed the last train.")
  await expect(dialogue).toContainText("Ready to apply")
  await dialogue.click()
  await expect(detail(form)).toContainText("Tracked edit")
  await expect(detail(form)).toContainText("Recheck approvals")
  await button(form, "Select ready edits").click()
  await row(form, "The doors slam shut.").click()
  const include = detail(form).getByRole("checkbox", { name: "Include this edit" })
  await expect(include).toBeChecked()
  await include.press("Space")
  await expect(include).not.toBeChecked()
  expect((await current()).revision).toBe(saved.revision)
  await apply(form)
  await expect(line(page, "arrival")).toBeFocused()
  await expect(line(page, "arrival")).toHaveValue("We missed the last train.")
  await expect(line(page, "guard")).toHaveValue("The guard turns away.")
  await expect(line(page, "doors")).toHaveValue("The doors close.")
  const edited = await current()
  expect(edited.revision).toBe(saved.revision + 1)
  expect(edited.scenes[1].blocks[0]).toMatchObject({
    id: "arrival",
    speaker: "sara",
    text: "We missed the last train.",
    meta: { voice: "pickup", status: "review", translations: { fr: { status: "review" } } },
  })
  expect(edited.scenes[1].blocks[2]).toEqual(saved.scenes[1].blocks[2])
  await page.keyboard.press("Control+z")
  await expect(line(page, "arrival")).toHaveValue("Our train is late.")
  await expect(line(page, "guard")).toHaveValue("The guard nods.")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await current()).scenes).toEqual(saved.scenes)
})

test("bulk selection skips competing local wording until the writer explicitly overrides it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { file, current } = await exportCopy(page)
  await page.keyboard.press("Escape")
  await expect(modal(page)).toBeHidden()
  await line(page, "platform").fill("A porter crosses the platform.")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await current()).scenes[0].blocks[0].text)
    .toBe("A porter crosses the platform.")
  const local = await current()
  await open(page)
  const form = await compare(
    page,
    returned(file, (xml) =>
      xml
        .replace("The platform is empty.", "Rain falls on the platform.")
        .replace("The guard nods.", "The guard checks his watch."),
    ),
  )
  const conflict = row(form, "Rain falls on the platform.")
  await expect(conflict).toContainText("Changed in Plotema")
  await button(form, "Select ready edits").click()
  await conflict.click()
  await expect(detail(form)).toContainText("A porter crosses the platform.")
  await expect(detail(form)).toContainText("The platform is empty.")
  const override = detail(form).getByRole("checkbox", { name: "Use returned wording over my current text" })
  await expect(override).not.toBeChecked()
  await override.press("Space")
  await expect(override).toBeChecked()
  await apply(form)
  await expect(line(page, "platform")).toHaveValue("Rain falls on the platform.")
  const merged = await current()
  expect(merged.revision).toBe(local.revision + 1)
  expect(merged.scenes[1].blocks[1].text).toBe("The guard checks his watch.")
  await page.keyboard.press("Control+z")
  await expect(line(page, "platform")).toHaveValue("A porter crosses the platform.")
})

test("reject a truncated review copy without changing the saved script", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { file, saved, current } = await exportCopy(page)
  const form = await compare(page, file.subarray(0, -10))
  await expect(form).toContainText("Choose a valid DOCX review copy from this project")
  await expect(form.locator(".wr-row")).toHaveCount(0)
  await expect(form.getByRole("button", { name: /Apply selected edits/ })).toHaveCount(0)
  expect(await current()).toEqual(saved)
})

test("search, keyboard review and confirmation keep the full selection across filters", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { file, current } = await exportCopy(page)
  const form = await compare(
    page,
    returned(file, (xml) =>
      xml
        .replace("Our train is late.", "We're late.")
        .replace("The guard nods.", "The guard agrees.")
        .replace("The doors close.", "The doors open."),
    ),
  )
  const guard = row(form, "The guard agrees.")
  await guard.click()
  await guard.press("ArrowDown")
  await expect(row(form, "The doors open.")).toBeFocused()
  await expect(detail(form)).toContainText("The doors open.")
  const find = form.getByRole("textbox", { name: "Find text, a scene or a speaker" })
  await find.fill("Sara Hall")
  await expect(form.locator(".wr-row")).toHaveCount(1)
  await button(form, "Select ready edits").click()
  await find.fill("guard")
  await expect(form.locator(".wr-row")).toHaveCount(1)
  await button(form, "Select ready edits").click()
  await page.setViewportSize({ width: 390, height: 810 })
  await form.getByRole("button", { name: /Review selection/ }).click()
  await expect(form.locator(".wr-row")).toHaveCount(2)
  await expect(form).not.toContainText("The doors open.")
  expect(await form.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await button(form, "Back").click()
  await expect(find).toHaveValue("guard")
  await apply(form)
  const lines = (await current()).scenes[1].blocks
  expect(lines.map((b) => b.text)).toEqual(["We're late.", "The guard agrees.", "The doors close."])
})
test("an intervening save prevents a reviewed batch from overwriting the newer script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { file, saved, current } = await exportCopy(page)
  const form = await compare(
    page,
    returned(file, (xml) => xml.replace("The guard nods.", "The guard smiles.")),
  )
  await button(form, "Select ready edits").click()
  await form.getByRole("button", { name: /Review selection/ }).click()
  saved.scenes[1].blocks[1].text = "The guard leaves."
  const changed = await request(page, "save", { project: saved })
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await expect(form.getByRole("alert")).toBeVisible()
  expect(await current()).toEqual(changed)
  await expect(form.getByRole("button", { name: /Apply selected edits/ })).toBeDisabled()
  await button(form, "Load latest and compare").click()
  await expect(detail(form)).toContainText("The guard leaves.")
  await expect(detail(form).getByRole("checkbox")).not.toBeChecked()
  await detail(form).getByRole("checkbox").press("Space")
  await apply(form)
  expect((await current()).scenes[1].blocks[1].text).toBe("The guard smiles.")
})

test("changing direction in Plotema shows both values and requires confirmation after returning from Word", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { file, saved, current } = await exportCopy(page)
  const form = await compare(
    page,
    returned(file, (xml) => xml.replace("Our train is late.", "We missed it.")),
  )
  await button(form, "Select ready edits").click()
  await page.keyboard.press("Escape")
  const prompt = page.getByRole("dialog", { name: "Discard the selection?" })
  await expect(prompt).toBeVisible()
  await button(prompt, "Cancel").click()
  await expect(detail(form).getByRole("checkbox")).toBeChecked()
  await form.getByRole("button", { name: /Review selection/ }).click()
  saved.scenes[1].blocks[0].meta!.direction = "Quietly"
  const changed = await request(page, "save", { project: saved })
  await form.getByRole("button", { name: /Apply selected edits/ }).click()
  await button(form, "Load latest and compare").click()
  await expect(form.locator(".wr-context")).toContainText("Quietly")
  await expect(detail(form)).toContainText("Context changed")
  await expect(button(form, "Select ready edits")).toBeDisabled()
  await expect(detail(form).getByRole("checkbox")).not.toBeChecked()
  await expect(form.getByRole("button", { name: /Review selection/ })).toBeDisabled()
  expect(await current()).toEqual(changed)
})
