import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import type { Project, Summary } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 960 },
})

const fountain = `EXT. MARKET - EVENING

= A storm empties the square.

The last stall folds.

# The night shift

= A missing ticket delays the last ferry.

EXT. PIER - NIGHT

The queue stretches past the gate.

## Lost property

= The clerk retraces the passenger's steps.

INT. BOOTH - NIGHT

= A clue appears in the ledger.

The clerk checks the book.

INT. STORE ROOM - NIGHT

An envelope lies under the till.

# The crossing

= The boat gets under way.

EXT. RIVER - DAWN

The skyline recedes.
`

async function read<T>(page: Page, action: "list" | "get", payload = {}): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

test("import nested Fountain sections and edit across the parent group without crossing its boundaries", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Last ferry.fountain",
    mimeType: "text/plain",
    buffer: Buffer.from(fountain),
  })
  await button(dialog, "Import").click()
  const script = page.locator(".script-pane")
  const active = script.locator(".manuscript")
  await expect(active.locator(".slug")).toHaveValue("EXT. MARKET - EVENING")

  const [project] = await read<Summary[]>(page, "list")
  const get = () => read<Project>(page, "get", { id: project.id })
  const original = await get()
  expect(original.scenes).toHaveLength(5)
  const [market, pier, booth, store, river] = original.scenes
  const scene = ({ id }: { id: string }) => ({ type: "scene", id })
  expect(original.outline).toMatchObject([
    scene(market),
    {
      type: "group",
      title: "The night shift",
      summary: "A missing ticket delays the last ferry.",
      children: [
        scene(pier),
        {
          type: "group",
          title: "Lost property",
          summary: "The clerk retraces the passenger's steps.",
          children: [scene(booth), scene(store)],
        },
      ],
    },
    { type: "group", title: "The crossing", summary: "The boat gets under way.", children: [scene(river)] },
  ])
  expect(original.scenes.map((s) => s.synopsis)).toEqual([
    "A storm empties the square.",
    "",
    "A clue appears in the ledger.",
    "",
    "",
  ])

  await page.locator(".scene-link").filter({ hasText: "INT. BOOTH - NIGHT" }).click()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await button(script, "Script view").click()
  await page.getByRole("menuitem", { name: "Top-level group", exact: true }).click()
  const bar = script.locator(".flow-bar")
  const previous = button(bar, "Previous scene")
  const next = button(bar, "Next scene")
  await expect(bar.locator(".flow-section")).toHaveText("The night shift")
  await expect(bar.locator(".flow-index")).toHaveText("2 / 3")
  await expect(script.locator('[data-scene="' + market.id + '"]')).toHaveCount(0)
  await expect(script.locator('[data-scene="' + river.id + '"]')).toHaveCount(0)
  await previous.click()
  await expect(active).toHaveAttribute("data-scene", pier.id)
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await next.click()
  await expect(active).toHaveAttribute("data-scene", store.id)
  await expect(next).toBeDisabled()

  const line = script.locator("#b-" + booth.blocks[0].id)
  await expect(line).toHaveValue("The clerk checks the book.")
  await line.click()
  await expect(line).toBeFocused()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText(" One name is missing.")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await get()).scenes[2].blocks[0].text)
    .toBe("The clerk checks the book. One name is missing.")
  const saved = await get()
  expect(saved.outline).toEqual(original.outline)
  expect(saved.scenes[2].synopsis).toBe(booth.synopsis)
  expect(saved.scenes[3].blocks).toEqual(store.blocks)
})

const scriptDraft = `<FinalDraft DocumentType="Script"><Content>
<Paragraph Type="Outline 1"><Text>Act I · The departure</Text></Paragraph>
<Paragraph Type="Summary"><Text>The crew prepares for the final crossing.</Text></Paragraph>
<Paragraph Type="Outline 2"><Text>Last call</Text></Paragraph>
<Paragraph Type="Scene Heading" Number="14A"><SceneProperties Title="The manifest"/><Text>INT. TICKET OFFICE - NIGHT</Text></Paragraph>
<Paragraph Type="Summary"><Text>A missing name on the passenger list puts the last ferry at risk.</Text></Paragraph>
<Paragraph Type="Note"><Text>Check the passenger count with continuity.</Text></Paragraph>
<Paragraph Type="Action"><Text>Rain taps against the glass. Mira runs her finger down the final page of the manifest.</Text></Paragraph>
<Paragraph Type="Character"><Text>MIRA</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>There were </Text><Text Style="Italic">twelve</Text><Text> of us when we left.</Text></Paragraph>
<Paragraph Type="Character"><Text>OSCAR</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>Then we wait.</Text></Paragraph>
<Paragraph Type="Scene Heading" Number="15"><SceneProperties Title="A light on the quay"/><Text>EXT. QUAY - NIGHT</Text></Paragraph>
<Paragraph Type="Action"><Text>The harbor light goes out.</Text></Paragraph>
<Paragraph Type="Outline 2"><Text>Crossing</Text></Paragraph>
<Paragraph Type="Scene Heading" Number="16"><SceneProperties Title="Open water"/><Text>EXT. FERRY DECK - NIGHT</Text></Paragraph>
<Paragraph Type="Character"><Text>OSCAR</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>We have company.</Text></Paragraph>
<Paragraph Type="Outline 1"><Text>Act II · The island</Text></Paragraph>
<Paragraph Type="Scene Heading" Number="17"><SceneProperties Title="Low tide"/><Text>EXT. LIGHTHOUSE - DAWN</Text></Paragraph>
<Paragraph Type="Action"><Text>The fog lifts.</Text></Paragraph>
</Content></FinalDraft>`

test("inspect the exact FDX handoff before saving or exporting it", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog
    .locator("input[type=file]")
    .setInputFiles({ name: "Last ferry.fdx", mimeType: "application/xml", buffer: Buffer.from(scriptDraft) })
  await dialog.getByRole("button", { name: /Preview file/ }).click()
  const article = dialog.getByRole("article")
  await expect(article).toContainText("The manifest")
  await expect(article).toContainText("Check the passenger count")
  await expect(article.getByText("twelve", { exact: true })).toHaveCSS("font-style", "italic")
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
  const capture = async (name: string) => {
    if (!process.env.PLOTEMA_EXCHANGE_SHOTS) return
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await dialog.screenshot({
      path: process.env.PLOTEMA_EXCHANGE_SHOTS + "/" + name + ".png",
      animations: "disabled",
    })
  }
  await capture("reading")
  const search = dialog.getByRole("textbox", { name: "Search script" })
  await search.fill("company")
  await search.press("Enter")
  await expect(article).toContainText("Open water")
  await expect(article).toContainText("OSCAR")
  await button(dialog, "Clear").click()
  await dialog.getByText("Act I · The departure", { exact: true }).click()
  await expect(article).toContainText("The crew prepares")
  await button(dialog, "Back").click()
  await expect(dialog.locator("input[type=file]")).toHaveValue(/Last ferry\.fdx$/)
  await button(dialog, "Preview file").click()
  await expect(article).toContainText("The manifest")
  await button(dialog, "Import").click()
  await expect(page.locator(".script-pane .manuscript .slug")).toHaveValue("INT. TICKET OFFICE - NIGHT")
  const [saved] = await read<Summary[]>(page, "list")
  const data = await read<Project>(page, "get", { id: saved.id })
  expect(data.scenes).toHaveLength(4)
  expect(data.scenes[0].blocks).toHaveLength(3)
  expect(data.scenes[0].notes).toContain("passenger count")
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Export", exact: true }).click()
  await dialog.getByRole("button", { name: /File format/ }).click()
  await page.getByRole("option", { name: "Final Draft (.fdx)", exact: true }).click()
  await dialog.getByText("Include outline headings", { exact: true }).click()
  await dialog.getByText("Include scene and outline summaries", { exact: true }).click()
  await dialog.getByText("Include choices and rules as notes", { exact: true }).click()
  await capture("options")
  await button(dialog, "Preview file").click()
  await expect(article).toContainText("A missing name")
  await expect(article).not.toContainText("passenger count")
  await expect(dialog.locator(".ox-group")).toHaveCount(4)
  await button(dialog, "Back").click()
  await expect(dialog.getByRole("checkbox", { name: "Include outline headings" })).toBeChecked()
  const preview = page.waitForResponse(
    (r) => r.url().endsWith("/api/call") && r.request().postDataJSON()?.action === "export",
  )
  await button(dialog, "Preview file").click()
  const text = await (await preview).json()
  await expect(article).toContainText("The manifest")
  const event = page.waitForEvent("download")
  await button(dialog, "Export").click()
  const bytes = await readFile(await (await event).path(), "utf8")
  expect(bytes).toBe(text)
  expect(bytes).toContain('Type="Outline 2"')
  expect(bytes).toContain("The crew prepares")
  expect(bytes).not.toContain("passenger count")
})

test("file review keeps search and paging usable in a narrow light window", async ({ page, signIn }) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  const text =
    fountain +
    "\n" +
    Array.from({ length: 60 }, (_, i) => "\n.INT. HALL " + i + "\n\n!Mark " + i + "\n").join("")
  await dialog
    .locator("input[type=file]")
    .setInputFiles({ name: "Last ferry.fountain", mimeType: "text/plain", buffer: Buffer.from(text) })
  await dialog.getByRole("button", { name: /Preview file/ }).click()
  await expect(dialog.getByRole("article")).toContainText("A storm")
  await page.setViewportSize({ width: 390, height: 760 })
  const search = dialog.getByRole("textbox", { name: "Search script" })
  await search.fill("Mark 57")
  await expect(dialog.getByRole("article")).toContainText("Mark 57")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  const geometry = await dialog.locator(".world-search").evaluate((root) => {
    const field = root.getBoundingClientRect()
    const icon = root.querySelector("label svg")!.getBoundingClientRect()
    const input = root.querySelector("input")!.getBoundingClientRect()
    return {
      gap: input.left - icon.right,
      delta: Math.abs((icon.top + icon.bottom - field.top - field.bottom) / 2),
      overflow: root.scrollWidth - root.clientWidth,
    }
  })
  expect(geometry.gap).toBeGreaterThanOrEqual(4)
  expect(geometry.delta).toBeLessThan(1.5)
  expect(geometry.overflow).toBeLessThanOrEqual(1)
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_EXCHANGE_SHOTS)
    await dialog.screenshot({
      path: process.env.PLOTEMA_EXCHANGE_SHOTS + "/narrow.png",
      animations: "disabled",
    })
  await button(dialog, "Clear").click()
  await dialog.getByRole("button", { name: /Outline · 41/ }).click()
  // The first page includes the cover, three folders, five original scenes and 31 new scenes.
  await expect(dialog.getByRole("article")).toContainText("Mark 31")
  await button(dialog, "Cancel").click()
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
})

test("invalid UTF-8 never creates a damaged screenplay through preview or direct import", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Pier.fountain",
    mimeType: "text/plain",
    buffer: Buffer.concat([Buffer.from("EXT. DOCK\n\n!A bell rings "), Buffer.from([0xc3, 0x28])]),
  })
  await button(dialog, "Preview file").click()
  await expect(dialog.getByRole("alert")).toContainText("UTF-8")
  await expect(button(dialog, "Import")).toBeDisabled()
  await button(dialog, "Back").click()
  await button(dialog, "Import").click()
  await expect(dialog.getByRole("alert")).toContainText("UTF-8")
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
})

test("a fourth outline level is available in Fountain and explained in FDX", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Crossing.fountain",
    mimeType: "text/plain",
    buffer: Buffer.from("# Season\n## Episode\n### Sequence\n#### First act\nEXT. HARBOR - DAWN"),
  })
  await button(dialog, "Import").click()
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: "Export", exact: true }).click()
  const format = dialog.getByRole("button", { name: /File format/ })
  await format.click()
  await page.getByRole("option", { name: "Final Draft (.fdx)", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Export", exact: true })).toContainText(
    "FDX supports three outline levels",
  )
  await expect(dialog.getByRole("checkbox", { name: "Include outline headings" })).toHaveCount(0)
  await format.click()
  await page.getByRole("option", { name: "Fountain (.fountain)", exact: true }).click()
  await dialog.getByText("Include outline headings", { exact: true }).click()
  await button(dialog, "Preview file").click()
  await expect(dialog.locator(".ox-group")).toHaveCount(4)
  await expect(dialog.locator(".ox-group").last()).toHaveText("First act")
})

const production = `<FinalDraft>
<Content>
  <Paragraph Type="Scene Heading" Number="8"><Text>EXT. PIER - NIGHT</Text></Paragraph>
  <Paragraph Type="Shot"><Text>The gate swings shut.</Text></Paragraph>
  <Paragraph Type="Scene Heading" Number="14A"><SceneProperties Title="The manifest"/><Text>INT. TICKET OFFICE - NIGHT</Text></Paragraph>
  <Paragraph Type="Note"><Text>Check the passenger count.</Text></Paragraph>
  <Paragraph Type="Character"><Text>MIRA</Text></Paragraph>
  <Paragraph Type="Dialogue">
    <Text RevisionID="2" Style="Bold+Strikeout">The last boat was empty.</Text>
    <Other><Paragraph Type="Dialogue"><Text>We never saw him leave the island.</Text></Paragraph></Other>
  </Paragraph>
  <Extra><Text>Compare the passenger list with the ledger.</Text></Extra>
  <Paragraph Type="Scene Heading" Number="15" Omitted="Yes"><Text>EXT. WAREHOUSE</Text></Paragraph>
  <Paragraph Type="Action"><Text>A door opens.</Text></Paragraph>
</Content>
<UnanchoredScriptNotes><ScriptNote><Paragraph><Text>Ask the producer.</Text></Paragraph></ScriptNote></UnanchoredScriptNotes>
<LockedPages><Page Number="3"/></LockedPages>
</FinalDraft>`

async function uploadFdx(page: Page, text: string) {
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Last ferry.fdx",
    mimeType: "application/xml",
    buffer: Buffer.from(text),
  })
  return dialog
}

test("an active numbered scene cannot be exported as OMITTED in Fountain or FDX", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const dialog = await uploadFdx(page, scriptDraft)
  await button(dialog, "Import").click()
  const heading = page.locator(".script-pane .manuscript .slug")
  await expect(heading).toHaveValue("INT. TICKET OFFICE - NIGHT")
  const [project] = await read<Summary[]>(page, "list")
  const scene = async () => (await read<Project>(page, "get", { id: project.id })).scenes[0]
  const original = await scene()
  expect(original.productionNumber).toBe("14A")
  expect(original.omitted).toBeFalsy()
  const line = page.locator("#b-" + original.blocks[2].id)
  await expect(line).toHaveValue("Then we wait.")
  await heading.fill("Omitted")
  await heading.press("Control+s")
  await expect.poll(async () => (await scene()).heading).toBe("Omitted")

  const formats = [
    ["Fountain (.fountain)", "#14A#"],
    ["Final Draft (.fdx)", 'Number="14A"'],
  ]
  async function openExport(name: string) {
    await button(page, "File").click()
    await page.getByRole("menuitem", { name: "Export", exact: true }).click()
    await dialog.getByRole("button", { name: /File format/ }).click()
    await page.getByRole("option", { name, exact: true }).click()
  }
  const downloads: string[] = []
  page.on("download", (file) => downloads.push(file.suggestedFilename()))
  for (const [format] of formats) {
    await openExport(format)
    await button(dialog, "Export").press("Enter")
    const warning = dialog.getByRole("alert")
    await expect(warning).toBeVisible()
    await expect(warning).toHaveText(/^Rename the scene heading or title.*OMITTED/)
    await expect(warning).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(heading).toHaveValue("Omitted")
    await expect(line).toHaveValue("Then we wait.")
    expect(await scene()).toEqual({ ...original, heading: "Omitted" })
  }
  expect(downloads).toHaveLength(0)

  await heading.fill("INT. OFFICE - DAWN")
  for (const [format, number] of formats) {
    await openExport(format)
    const event = page.waitForEvent("download")
    await button(dialog, "Export").click()
    const text = await readFile(await (await event).path(), "utf8")
    expect(text).toContain(number)
    expect(text).toContain("INT. OFFICE - DAWN")
    expect(text).toContain("Then we wait.")
  }
})

test("review FDX losses on direct import and keep only chosen text in the corresponding scene notes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  let parses = 0
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call") && request.postDataJSON().action === "inspectFdx") parses++
  })
  const dialog = await uploadFdx(page, production)
  await button(dialog, "Import").click()
  const check = dialog.getByRole("tab", { name: /Import review/ })
  await expect(check).toHaveAttribute("aria-selected", "true")
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
  const rows = dialog.locator(".fx-entry")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("XML 10")
  const keep = dialog.getByRole("checkbox", { name: "Add to scene notes" })
  await dialog.getByText("Add to scene notes", { exact: true }).nth(1).click()
  await expect(keep.nth(1)).toBeChecked()
  await keep.first().press("Space")
  await expect(keep.first()).toBeChecked()
  await rows.first().getByRole("button", { name: /14A/ }).click()
  const article = dialog.getByRole("article")
  await expect(article).toContainText("The manifest")
  await expect(article.locator(".ox-notes")).toContainText("We never saw him leave the island.")
  await expect(article.locator(".ox-body")).not.toContainText("ledger")
  await check.click()
  await expect(keep.first()).toBeChecked()
  await dialog.getByText("Add to scene notes", { exact: true }).first().click()
  await expect(keep.first()).not.toBeChecked()
  await dialog.getByRole("button", { name: /Omitted scene text/ }).click()
  await expect(rows.last()).toContainText("A door opens.")
  await expect(keep).toHaveCount(0)
  await dialog.getByRole("button", { name: /Unattached notes/ }).click()
  await expect(rows.first()).toContainText("Ask the producer.")
  await expect(keep).toHaveCount(0)
  const file = page.waitForEvent("download")
  await button(dialog, "Save report").click()
  const contents = await readFile(await (await file).path(), "utf8")
  expect(contents).toContain("XML 10")
  expect(contents).toContain("Revision marks removed")
  expect(contents).toContain("14A · The manifest")
  expect(contents).not.toContain("<FinalDraft>")
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
  await button(dialog, "Import").click()
  await expect(page.locator(".script-pane .manuscript .slug")).toHaveValue("EXT. PIER - NIGHT")
  const list = await read<Summary[]>(page, "list")
  expect(list).toHaveLength(1)
  const saved = await read<Project>(page, "get", { id: list[0].id })
  expect(saved.scenes[1].notes).toBe(
    "Check the passenger count.\nCompare the passenger list with the ledger.",
  )
  expect(saved.scenes[1].blocks).toHaveLength(1)
  expect(saved.scenes[1].blocks[0].text).toBe("The last boat was empty.")
  expect(saved.scenes[2].omitted).toBe(true)
  expect(JSON.stringify(saved)).not.toMatch(/We never saw|A door opens|Ask the producer|Strikeout/)
  expect(parses).toBe(1)
})

test("the FDX preview can be abandoned and clean files still import directly", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const dialog = await uploadFdx(page, production)
  await button(dialog, "Preview file").click()
  await dialog.getByText("Add to scene notes", { exact: true }).first().click()
  await expect(dialog.getByRole("checkbox").first()).toBeChecked()
  await button(dialog, "Back").click()
  await expect(dialog.locator("input[type=file]")).toHaveValue(/Last ferry\.fdx$/)
  await button(dialog, "Import").click()
  await expect(dialog.getByRole("checkbox").first()).not.toBeChecked()
  await button(dialog, "Cancel").click()
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
  await uploadFdx(page, scriptDraft)
  await button(dialog, "Import").click()
  await expect(page.locator(".script-pane .manuscript .slug")).toHaveValue("INT. TICKET OFFICE - NIGHT")
  expect(await read<Summary[]>(page, "list")).toHaveLength(1)
})

test("large FDX reviews paginate excerpts and cannot attach truncated text", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 390, height: 740 })
  const rows = Array.from(
    { length: 151 },
    (_, i) => "<Other><Text>" + (i === 0 ? "😀".repeat(360) : "Brief " + i) + "</Text></Other>",
  ).join("\n")
  const dialog = await uploadFdx(page, production.replace(/<Extra>.*<\/Extra>/, rows))
  await button(dialog, "Import").click()
  const categories = dialog.locator(".fx-picker")
  await expect(categories).toBeVisible()
  await expect(categories).toContainText("152")
  await categories.getByRole("button").click()
  await page.getByRole("option", { name: /Converted to action/ }).click()
  await expect(dialog.locator(".fx-entry")).toContainText("The gate swings shut.")
  await categories.getByRole("button").click()
  await page.getByRole("option", { name: /Text left out/ }).click()
  await expect(dialog.locator(".fx-entry")).toHaveCount(12)
  await expect(dialog.locator(".fx-entry").nth(1).getByRole("checkbox")).toHaveCount(0)
  await expect(dialog.locator(".fx-body section")).toContainText("100 examples")
  await dialog.getByRole("button", { name: /Text left out · 13/ }).click()
  await expect(dialog.locator(".fx-entry").first()).toContainText("Brief 11")
  await dialog.getByText("Add to scene notes", { exact: true }).first().click()
  await expect(dialog.getByRole("checkbox").first()).toBeChecked()
  await dialog.getByRole("tab", { name: "Script", exact: true }).click()
  await dialog.getByRole("tab", { name: /Import review/ }).click()
  await expect(dialog.getByRole("checkbox").first()).toBeChecked()
  for (const width of [390, 320, 768, 1366]) {
    await page.setViewportSize({ width, height: 740 })
    await expect
      .poll(() =>
        dialog
          .locator(".fx-review, .fx-body, .fx-body section, .fx-body > nav, .fx-switch, .fx-picker")
          .evaluateAll((els) => Math.max(...els.map((el) => el.scrollWidth - el.clientWidth))),
      )
      .toBeLessThanOrEqual(1)
  }
  await button(dialog, "Cancel").click()
  expect(await read<Summary[]>(page, "list")).toHaveLength(0)
})
