import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene } from "../src/model"
import { button, test, users } from "./accountServer"
import { wave } from "./wave"

function work() {
  const project = makeProject("Night Watch", "The north pier")
  project.id = "watch"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  const first = project.scenes[0]
  first.id = "pier"
  first.blocks = [
    { ...makeBlock("action", "A green light blinks across the harbour."), id: "light" },
    {
      ...makeBlock("dialogue", "Wait for {name}.", "lia"),
      id: "wait",
      meta: {
        voice: "recorded",
        listener: "ben",
        direction: "Under her breath",
        translations: { it: { text: "Aspetta {name}.", status: "final" } },
      },
    },
    ...[
      "Do you hear the bell?",
      "It stopped at midnight.",
      "Someone is still out there.",
      "Could be a fishing boat.",
      "No. The engine sounds wrong.",
      "Where is the launch?",
      "On the far side of the pier.",
      "Then we have time.",
      "You have the keys, right?",
    ].map((text, i) => ({ ...makeBlock("dialogue", text, i % 2 ? "lia" : "ben"), id: "radio" + i })),
  ]
  const last = makeScene("The ferry")
  last.id = "ferry"
  last.blocks = [{ ...makeBlock("dialogue", "Last call.", "ben"), id: "last" }]
  first.choices = [{ id: "board", label: "Board the ferry", target: "ferry", condition: "", effect: "" }]
  project.scenes.push(last)
  const head = {
    format: "plotema-script/1",
    sceneCount: project.scenes.length,
    project: { ...project, scenes: [] },
  }
  return [head, ...project.scenes].map((row) => JSON.stringify(row)).join("\n")
}

test.use({ pagedScript: work(), trace: "off", video: "off", screenshot: "off" })
const reader = (page: Page) => page.getByRole("dialog", { name: "Read script", exact: true })
const desk = (page: Page) => page.getByRole("dialog", { name: "Translate scene", exact: true })
const target = (page: Page, id: string) => desk(page).getByLabel("Translation · " + id, { exact: true })
const language = (page: Page) => page.getByRole("combobox", { name: "Target language" })
async function open(page: Page) {
  await page.getByRole("button", { name: /^Night Watch Paged script/ }).click()
  await expect(reader(page).locator(".read-chapter")).toContainText("Wait for {name}.")
}
async function choose(page: Page, id: string, status: string) {
  await button(desk(page), "Translation status · " + id).click()
  await page.getByRole("menuitem", { name: status, exact: true }).click()
}

test.describe("translated voice in the paged editor", () => {
  test.use({ managed: true, pagedScript: "" })

  test("preview a dub pickup on page two in Czech and distinguish a saved pickup from a draft", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const { origin } = new URL(page.url())
    const call = async (action: string, payload: object) => {
      const response = await page.request.post(origin + "/api/call", {
        headers: { Origin: origin }, data: { action, payload, username: users.editor.username },
      })
      expect(response.status(), action).toBe(200)
      return response.json()
    }
    const [head, first, last] = work().split("\n").map((row) => JSON.parse(row))
    const file = await call("putAsset", { base64: wave(), mime: "audio/wav" })
    const clip = { ...file, id: "keys", name: "Quai.wav", description: "" }
    const line = first.blocks[10]
    const original = "Tu as les clés, non ?"
    const replacement = "C’est toi qui as les clés ?"
    line.meta = {
      voice: "recorded",
      translations: {
        fr: { text: original, status: "final" },
        it: { text: "Hai le chiavi, vero?", status: "final" },
      },
      voiceTracks: { fr: { voice: "recorded", audioId: clip.id }, it: { voice: "pending" } },
    }
    const project = { ...head.project, scenes: [first, last], assets: [clip] }
    const { id } = await call("createPagedScript", { project })
    const read = async (revision: number) =>
      (await call("scriptScene", { id, revision, position: 0, sceneId: first.id })).scene
    const baseline = await read(1)
    await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
    await page.reload()
    await button(page, project.title).click()
    await expect(page.locator(".read-chapter")).toContainText(line.text)
    await page.setViewportSize({ width: 320, height: 812 })

    const editor = page.getByRole("dialog", { name: "Přeložit scénu", exact: true })
    const locale = editor.getByRole("combobox", { name: "Cílový jazyk" })
    const field = editor.getByLabel("Překlad · " + line.id, { exact: true })
    const status = button(editor, "Stav překladu · " + line.id)
    const voice = editor.locator(".translation-voice")
    const memory = page.getByRole("dialog", { name: "Překladová paměť", exact: true })
    const launch = button(editor, "Překladová paměť · " + line.id)
    const entry = memory.getByRole("textbox", { name: "Překlad", exact: true })
    const apply = button(memory, "Použít změny")
    async function secondPage() {
      const translate = button(page, "Přeložit scénu")
      await expect(translate).toBeEnabled()
      await translate.press("Enter")
      await expect(locale).toHaveValue("fr")
      await button(editor, "Další stránka").press("Enter")
      await expect(editor.locator("footer")).toContainText("11–12 / 12")
      await field.focus()
    }
    async function shot(name: string) {
      if (!process.env.PLOTEMA_GLOSSARY_SHOTS) return
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: "target/translation-voice-paged-" + name + "-cs.png", animations: "disabled" })
    }
    async function checkVoice(state: "recorded" | "pending" | "pickup", preview = false, indicator = voice) {
      await expect(indicator).toHaveAttribute("data-voice", state)
      if (preview) await expect(indicator).toHaveAttribute("data-preview", "true")
      else await expect(indicator).not.toHaveAttribute("data-preview", "true")
      await indicator.scrollIntoViewIfNeeded()
      await expect(indicator).toBeInViewport({ ratio: 0.99 })
      expect(await indicator.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    }
    await secondPage()
    await expect(field).toHaveValue(original)
    await expect(field).toHaveAccessibleDescription("Dabing · Nahráno · Zvuk připojen")
    await shot("recorded")
    await checkVoice("recorded")
    await expect(editor.locator(".pg-loc-unit").last().locator(".translation-voice")).toHaveCount(0)
    await status.press("Enter")
    await page.getByRole("menuitem", { name: "Ke kontrole", exact: true }).press("Enter")
    await expect(field).toHaveValue(original)
    await checkVoice("pickup", true)
    await expect(field).toHaveAccessibleDescription("Dabing · Po uložení přetočit · Zvuk připojen")
    await shot("preview")
    const memoryVoice = memory.locator(".translation-voice")
    await launch.press("Enter")
    await checkVoice("pickup", true, memoryVoice)
    await entry.press("Escape")
    await expect(launch).toBeFocused()
    await button(editor, "Zpět · " + line.id).press("Enter")
    await expect(status).toContainText("Hotovo")
    await checkVoice("recorded")
    await locale.fill("it")
    await locale.press("Tab")
    await expect(field).toHaveValue(line.meta.translations.it.text)
    await checkVoice("pending")
    await locale.fill("fr")
    await locale.press("Tab")
    await checkVoice("recorded")

    await launch.press("Enter")
    await checkVoice("recorded", false, memoryVoice)
    await entry.fill(replacement)
    await checkVoice("pickup", true, memoryVoice)
    await expect(apply).toBeEnabled()
    await expect(entry).toHaveAccessibleDescription("Dabing · Po uložení přetočit · Zvuk připojen")
    await shot("memory")
    await entry.press("Escape")
    await expect(memory).toHaveCount(0)
    await expect(launch).toBeFocused()
    await expect(field).toHaveValue(original)
    await checkVoice("recorded")
    expect(await read(1)).toEqual(baseline)

    await launch.press("Enter")
    await entry.fill(replacement)
    await expect(apply).toBeEnabled()
    await apply.press("Enter")
    await expect(memory).toHaveCount(0)
    await expect(field).toHaveValue(replacement)
    await expect(status).toContainText("Koncept")
    await checkVoice("pickup", true)
    expect(await editor.locator(".pg-loc-list").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await field.press("Control+s")
    await expect(editor).toHaveCount(0)
    await expect(page.locator(".pg-head")).toContainText("Verze 2")
    const expected = structuredClone(baseline)
    expected.blocks[10].meta.translations.fr = { text: replacement, status: "draft" }
    expected.blocks[10].meta.voiceTracks.fr.voice = "pickup"
    expect(await read(2)).toEqual(expected)
    await secondPage()
    await expect(field).toHaveValue(replacement)
    await checkVoice("pickup")
    await expect(field).toHaveAccessibleDescription("Dabing · Přetočit · Zvuk připojen")
    await shot("saved")
    await field.fill(original)
    await checkVoice("pickup")
    await button(editor, "Zpět · " + line.id).press("Enter")
    await expect(field).toHaveValue(replacement)
    await checkVoice("pickup")
  })
})

test("translate across pages, review placeholders and find a saved choice by its translation", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await open(page)
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await button(reader(page), "Translate scene").click()
  await expect(target(page, "wait")).toHaveValue("Aspetta {name}.")
  await language(page).fill("fr-CA")
  await target(page, "wait").fill("Attends.")
  await expect(language(page)).toBeDisabled()
  await choose(page, "wait", "Final")
  await button(desk(page), "Save changes · 1").click()
  await expect(desk(page).getByRole("alert")).toContainText("placeholders")
  await target(page, "wait").fill("Attends {name}.")
  await choose(page, "wait", "Final")
  await button(desk(page), "Next page").click()
  await target(page, "board").fill("Embarquer sur le traversier")
  await choose(page, "board", "In review")
  await button(desk(page), "Cancel").click()
  await button(desk(page), "Keep editing").click()
  await button(desk(page), "Previous page").click()
  await expect(target(page, "wait")).toHaveValue("Attends {name}.")
  await button(desk(page), "Save changes · 2").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
  await reader(page).getByRole("tab", { name: "Script text" }).click()
  await button(reader(page), "Paragraph filters").click()
  const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
  await language(page).fill("FR-ca")
  await filters.locator(".select__trigger").first().click()
  await page.getByRole("option", { name: "In review", exact: true }).click()
  await button(filters, "Show results").click()
  const results = reader(page).locator(".pg-list")
  await expect(results.getByRole("option")).toHaveCount(1)
  await reader(page).getByRole("searchbox").fill("TRAVERSIER")
  await expect(results.locator("mark")).toHaveText("traversier")
  await expect(reader(page).locator('[data-selected-choice="true"]')).toContainText("Board the ferry")
  await button(reader(page), "Translate scene").click()
  await expect(target(page, "board")).toHaveValue("Embarquer sur le traversier")
  await choose(page, "board", "Final")
  await button(desk(page), "Save changes · 1").click()
  await expect(desk(page)).toHaveCount(0)
  await expect(reader(page).locator(".pagination")).toContainText("0")
  await expect(results.getByRole("option")).toHaveCount(0)
  expect(actions).not.toContain("get")
  expect(actions).not.toContain("openProject")
})

test("a second session cannot replace a translation after a concurrent save", async ({
  page,
  browser,
  signIn,
}) => {
  const other = await browser.newPage()
  try {
    await signIn(page, "editor")
    await signIn(other, "editor")
    for (const p of [page, other]) {
      await open(p)
      await button(reader(p), "Translate scene").click()
      await expect(target(p, "wait")).toHaveValue("Aspetta {name}.")
    }
    await target(other, "wait").fill("Resta qui, {name}.")
    await target(page, "wait").fill("Fermati, {name}.")
    await button(desk(page), "Save changes · 1").click()
    await expect(desk(page)).toHaveCount(0)
    await button(desk(other), "Save changes · 1").click()
    await expect(desk(other).getByRole("alert")).toContainText("The scene changed")
    await expect(target(other, "wait")).toHaveValue("Resta qui, {name}.")
    await expect(button(desk(other), "Copy changes")).toBeVisible()
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "wait")).toHaveValue("Fermati, {name}.")
  } finally {
    await other.close()
  }
})

test("reviewers can search target strings but have no translation editor", async ({ page, signIn }) => {
  await signIn(page, "reviewer")
  await expect(reader(page).locator(".read-chapter")).toContainText("Wait for {name}.")
  await reader(page).getByRole("tab", { name: "Script text" }).click()
  await button(reader(page), "Paragraph filters").click()
  await language(page).fill("it")
  await page.getByRole("option", { name: "it", exact: true }).click()
  await expect(page.getByRole("button", { name: /Quality checks/ })).toHaveCount(0)
  await button(page.getByRole("dialog", { name: "Paragraph filters", exact: true }), "Show results").click()
  await reader(page).getByRole("searchbox").fill("Aspetta")
  await expect(reader(page).locator(".pg-list mark")).toHaveText("Aspetta")
  await expect(button(reader(page), "Translate scene")).toHaveCount(0)
})

test("keep the full save control visible and open a scene's unfinished queue in light mode", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await signIn(page, "editor")
  await open(page)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await button(reader(page), "Translate scene").click()
  await target(page, "light").fill("Un lampo verde.")
  const save = button(desk(page), "Save changes · 1")
  for (const width of [1280, 810, 420]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(save).toBeInViewport({ ratio: 1 })
    expect(await desk(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await button(desk(page), "Undo · light").click()
  await desk(page).locator(".select__trigger").click()
  await page.getByRole("option", { name: "Unfinished", exact: true }).click()
  await expect(desk(page)).toContainText("Matching strings · 11")
  await button(desk(page), "Find across script").click()
  await expect(reader(page).locator(".pg-list").getByRole("option")).toHaveCount(12)
  await expect(reader(page).locator(".pg-list")).not.toContainText("Aspetta")
  await expect(reader(page).locator(".pg-list")).toContainText("Last call.")
})

test.describe("reading limits", () => {
  const [header, first, last] = work().split("\n").map((line) => JSON.parse(line))
  first.blocks[1].text = "Wait."
  first.blocks[1].timing = { durationMs: 1200 }
  first.blocks[1].meta.translations.it.text = "Si\u0300!👩‍🚀"
  last.blocks[0].meta = { translations: { it: { text: "Sì.", status: "draft" } } }
  test.use({ pagedScript: [header, first, last].map((row) => JSON.stringify(row)).join("\n") })

  test("set reading limits by keyboard and distinguish untimed lines from valid translations", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
    await page.reload()
    await page.getByRole("button", { name: /^Night Watch/ }).click()
    await page.setViewportSize({ width: 320, height: 720 })
    await page.locator(".pg-toggle").click()
    await page.getByRole("tab", { name: "Text scénáře" }).click()
    const directory = page.locator(".pg-directory")
    const filters = page.getByRole("dialog", { name: "Filtry odstavců", exact: true })
    const edit = button(directory, "Filtry odstavců")
    const show = button(filters, "Zobrazit výsledky")
    const dialogue = filters.getByLabel("Počet znaků v replice")
    const choice = filters.getByLabel("Počet znaků ve volbě")
    const speed = filters.getByLabel("Znaků za sekundu")
    const quality = filters.getByRole("button", { name: /Kontrola kvality/ })
    await edit.click()
    await filters.getByRole("combobox", { name: "Cílový jazyk" }).fill("it")
    await page.getByRole("option", { name: "it", exact: true }).click()
    await quality.press("Enter")
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/limits-picker.png", animations: "disabled" })
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await expect(quality).toContainText("Délka a rychlost čtení")
    await expect(show).toBeDisabled()
    await page.keyboard.press("Tab")
    await expect(dialogue).toBeFocused()
    await dialogue.fill("3")
    await choice.fill("65537")
    await expect(show).toBeDisabled()
    await expect(filters.getByRole("alert")).toContainText("65 536")
    await choice.fill("65536")
    await expect(show).toBeEnabled()
    await speed.fill("101")
    await expect(show).toBeDisabled()
    await speed.fill("100")
    await expect(show).toBeEnabled()
    await speed.fill("3")
    await expect(show).toBeInViewport({ ratio: 1 })
    expect(await filters.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/limits-cs.png", animations: "disabled" })
    await show.press("Enter")
    const summary = directory.locator(".pg-translation-check")
    const warnings = directory.locator(".pg-translation-issue")
    await expect(summary).toContainText("Zkontrolované překlady · 2")
    await expect(directory.getByRole("option")).toHaveCount(1)
    await expect(warnings).toHaveText(["Překročen limit znaků · 4 / 3", "Překročen limit rychlosti čtení · 3,34 / 3"])
    await expect(warnings.last()).toBeInViewport()
    expect(await warnings.evaluateAll((list) => list.every((el) => el.scrollWidth <= el.clientWidth))).toBe(true)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/limits-results.png", animations: "disabled" })
    await directory.getByRole("option").click()
    await button(page, "Přeložit scénu").click()
    const editor = page.getByRole("dialog", { name: "Přeložit scénu", exact: true })
    const field = editor.getByLabel("Překlad · wait", { exact: true })
    await field.focus()
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/limits-editor-cs.png", animations: "disabled" })
    const preview = editor.locator(".pg-limit-preview")
    await expect(preview).toContainText("Překročen limit rychlosti čtení · 3,34 / 3")
    await field.fill("Sì!")
    await expect(preview).toContainText("Počet znaků v replice · 3 / 3")
    await expect(preview).toContainText("Znaků za sekundu · 2,5 / 3")
    await expect(field).toBeFocused()
    expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await button(editor, "Zpět · wait").click()
    await button(editor, "Zrušit").click()
    await page.locator(".pg-toggle").click()
    await edit.click()
    await choice.fill("0")
    await button(filters, "Zrušit").click()
    await edit.click()
    await expect(choice).toHaveValue("65536")
    await expect(speed).toHaveValue("3")
    await dialogue.fill("")
    await choice.fill("")
    await speed.fill("4")
    await show.press("Enter")
    await expect(summary).toContainText("Zkontrolované překlady · 1")
    await expect(directory).toContainText("Zkontrolované překlady splňují zadané limity.")
    await directory.getByRole("searchbox").fill("Last call")
    await expect(summary).toContainText("Zkontrolované překlady · 0")
    await expect(directory).toContainText("Na žádný překlad ve výběru se zadané limity nevztahují.")
    await edit.click()
    await speed.fill("0")
    await expect(show).toBeDisabled()
    await quality.press("Enter")
    await page.keyboard.press("Home")
    await page.keyboard.press("Enter")
    await expect(speed).toHaveCount(0)
    await show.press("Enter")
    await expect(summary).toHaveCount(0)
    await expect(directory.getByRole("option")).toContainText("Sì.")
  })
})

test.describe("inconsistent final translations", () => {
  const [header, first, last] = work().split("\n").map((line) => JSON.parse(line))
  const prefix = "Aspetta {name}. " + "segnalelontano".repeat(12) + " nel caffe\u0300 sul molo, "
  const original = prefix + "al tramonto."
  const other = prefix + "all'alba."
  const updated = prefix + "a mezzogiorno."
  const wait = first.blocks[1]
  wait.meta.translations.it.text = original
  const reply = structuredClone(wait)
  reply.id = "reply"
  reply.meta.translations.it.text = other
  last.blocks.push(reply)
  test.use({ pagedScript: [header, first, last].map((row) => JSON.stringify(row)).join("\n") })

  test("compare long final translations by keyboard, return to a narrow search and reload a stale comparison", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
    await page.reload()
    await page.getByRole("button", { name: /^Night Watch/ }).click()
    await page.setViewportSize({ width: 320, height: 720 })
    const toggle = page.locator(".pg-toggle")
    await expect(toggle).toBeEnabled()
    await toggle.press("Enter")
    await page.getByRole("tab", { name: "Text scénáře" }).press("Enter")
    const directory = page.locator(".pg-directory")
    const filters = page.getByRole("dialog", { name: "Filtry odstavců", exact: true })
    await button(directory, "Filtry odstavců").press("Enter")
    const locale = filters.getByRole("combobox", { name: "Cílový jazyk" })
    await locale.fill("it")
    await locale.press("Tab")
    const quality = filters.getByRole("button", { name: /Kontrola kvality/ })
    await quality.press("Enter")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await expect(quality).toContainText("Rozdílné finální překlady")
    const status = filters.getByRole("button", { name: /Stav překladu/ })
    await expect(status).toBeDisabled()
    await expect(status).toContainText("Hotovo")
    await button(filters, "Zobrazit výsledky").press("Enter")

    const summary = directory.locator(".pg-translation-check")
    const query = directory.getByRole("searchbox")
    const hit = directory.getByRole("option")
    await expect(summary).toContainText("Zkontrolované překlady · 2")
    await query.fill("tramonto")
    await expect(summary).toContainText("Zkontrolované překlady · 1")
    await expect(hit).toHaveCount(1)
    await expect(hit.locator("mark")).toHaveText("tramonto")
    await expect(hit.locator(".pg-translation-issue")).toContainText("Aspetta {name}.")
    expect(await directory.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/inconsistent-search-cs.png", animations: "disabled" })
    await hit.press("Enter")
    const launch = button(page.locator(".pg-right"), "Porovnat překlady")
    const compare = page.getByRole("dialog", { name: "Porovnat překlady", exact: true })
    const jump = button(compare, "Zobrazit druhý překlad")
    await launch.press("Enter")
    const versions = compare.locator(".translation-versions section > div")
    await expect(versions).toHaveText([original, other])
    const difference = versions.first().locator("mark").first()
    await expect(difference).toBeInViewport({ ratio: 0.99 })
    await expect(versions.first().locator("mark").last()).toContainText("tramonto")
    await expect(versions.last().locator("mark").last()).toContainText("alba")
    await versions.first().press("Control+Home")
    await expect(versions.first()).toBeFocused()
    await expect.poll(() => versions.first().evaluate((el) => el.scrollTop)).toBe(0)
    await versions.first().press("Control+End")
    await expect(difference).toBeInViewport({ ratio: 0.99 })
    expect(await compare.evaluate((el) =>
      [el, ...el.querySelectorAll(".modal__body, .translation-versions, .translation-versions section, .translation-versions section > div")]
        .every((node) => node.scrollWidth <= node.clientWidth + 1),
    )).toBe(true)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/inconsistent-compare-cs.png", animations: "disabled" })
    await page.keyboard.press("Escape")
    await expect(compare).toHaveCount(0)
    await expect(launch).toBeFocused()
    await page.keyboard.press("Enter")
    await jump.press("Enter")
    await expect(compare).toHaveCount(0)
    const active = page.locator(".read-block[data-current-line]")
    await expect(page.locator(".read-chapter")).toHaveAttribute("aria-label", last.title)
    await expect(active).toContainText(wait.text)
    await toggle.press("Enter")
    await expect(query).toHaveValue("")
    await toggle.press("Enter")
    await page.locator(".pg-scroll").press("Control+[")
    await expect(page.locator(".read-chapter")).toHaveAttribute("aria-label", first.title)
    await expect(active).toContainText(wait.text)
    await toggle.press("Enter")
    await expect(query).toHaveValue("tramonto")
    await expect(summary).toContainText("Zkontrolované překlady · 1")
    await expect(hit).toHaveAttribute("aria-selected", "true")
    await toggle.press("Enter")

    // Change the other scene after the reader pinned its page but before it fetches the pair.
    let raced = false
    await page.route("**/api/call", async (route) => {
      const body = route.request().postDataJSON()
      if (!raced && body.action === "scriptScene" && body.payload.sceneId === last.id) {
        raced = true
        const payload = {
          id: body.payload.id, revision: body.payload.revision, position: body.payload.position,
          sceneId: last.id, locale: "it",
          changes: [{ lineId: reply.id, source: wait.text, text: updated, status: "final" }],
        }
        const save = await route.fetch({ postData: { ...body, action: "saveScriptTranslations", payload } })
        expect(save.ok()).toBe(true)
      }
      await route.continue()
    })
    const stale = page.waitForResponse((response) => {
      if (!response.url().endsWith("/api/call")) return false
      const { action, payload } = response.request().postDataJSON()
      return action === "scriptScene" && payload.sceneId === last.id
    })
    await launch.press("Enter")
    expect((await stale).status()).toBe(409)
    await expect(compare.getByRole("alert")).toBeVisible()
    for (const text of [original, other]) await expect(compare).not.toContainText(text)
    await button(compare, "Načíst nejnovější").press("Enter")
    await expect(compare).toHaveCount(0)
    await expect(launch).toBeEnabled()
    await launch.press("Enter")
    await expect(versions).toHaveText([original, updated])
    const reuse = button(compare, "Použít jako koncept")
    await reuse.focus()
    await expect(reuse).toBeInViewport({ ratio: 1 })
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/reuse-long-cs.png", animations: "disabled" })
    await reuse.press("Enter")
    const editor = page.getByRole("dialog", { name: "Přeložit scénu", exact: true })
    const draft = editor.getByLabel("Překlad · wait", { exact: true })
    await expect(draft).toHaveValue(updated)
    await expect(button(editor, "Stav překladu · wait")).toContainText("Koncept")
    await expect(editor.getByRole("combobox", { name: "Cílový jazyk" })).toBeDisabled()
    await page.keyboard.press("Escape")
    await expect(editor.getByRole("alert")).toContainText("Neuložené změny")
    await button(editor, "Pokračovat v úpravách").press("Enter")

    const { origin } = new URL(page.url())
    const scene = { id: header.project.id, position: 0, sceneId: first.id }
    const call = (action: string, payload: object) => page.request.post(origin + "/api/call", {
      headers: { Origin: origin }, data: { action, payload, username: users.editor.username },
    })
    const competing = { text: "Fermati, {name}.", status: "final" }
    const saved = await call("saveScriptTranslations", {
      ...scene, revision: 2, locale: "it", changes: [{ ...competing, lineId: wait.id, source: wait.text }],
    })
    expect(saved.ok()).toBe(true)
    await button(editor, "Uložit změny · 1").press("Enter")
    await expect(editor.getByRole("alert")).toContainText("Scéna se změnila")
    await expect(button(editor, "Zkopírovat změny")).toBeVisible()
    await expect(draft).toHaveValue(updated)
    const persisted = await (await call("scriptScene", { ...scene, revision: 3 })).json()
    expect(persisted.scene.blocks[1].meta.translations.it).toEqual(competing)
  })

  test.describe("managed comparison", () => {
    test.use({ managed: true })

    test("deny comparison after an editor becomes a reviewer at the same revision", async ({
      page, browser, signIn,
    }) => {
      const owner = await browser.newPage()
      try {
        await signIn(owner, "admin")
        const { origin } = new URL(owner.url())
        const { id, title } = header.project
        const admin = async (action: string, payload: object) => {
          const response = await owner.request.post(origin + "/api/call", {
            headers: { Origin: origin },
            data: { action, payload, username: users.admin.username },
          })
          expect(response.status(), action).toBe(200)
          return response.json()
        }
        const grant = async (access: "editor" | "reviewer") => {
          const { version } = await admin("projectAccess", { id })
          await admin("updateProjectAccess", {
            id, version, owner: users.admin.username, members: [{ username: users.editor.username, access }],
          })
        }
        await grant("editor")
        await page.bringToFront()
        await signIn(page, "editor")
        const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
        const quality = filters.getByRole("button", { name: /Quality checks/ })
        const launch = button(reader(page), "Compare translations")
        const openFilters = async () => {
          await reader(page).getByRole("tab", { name: "Script text" }).click()
          await button(reader(page), "Paragraph filters").click()
          await language(page).fill("it")
          await page.getByRole("option", { name: "it", exact: true }).click()
        }
        await button(page, title).click()
        await expect(reader(page).locator(".read-chapter")).toContainText(wait.text)
        await openFilters()
        await quality.click()
        await page.getByRole("option", { name: "Inconsistent final translations", exact: true }).click()
        await button(filters, "Show results").click()
        await expect(launch).toBeEnabled()

        const saves: string[] = []
        let downgraded = false
        await page.route("**/api/call", async (route) => {
          const { action, payload } = route.request().postDataJSON()
          if (action.startsWith("save")) saves.push(action)
          if (!downgraded && action === "scriptScene" && payload.sceneId === last.id) {
            downgraded = true
            await grant("reviewer")
          }
          await route.continue()
        })
        const denied = page.waitForResponse((response) => {
          if (!response.url().endsWith("/api/call")) return false
          const { action, payload } = response.request().postDataJSON()
          return action === "scriptScene" && payload.sceneId === last.id
        })
        await launch.click()
        const response = await denied
        expect(response.status()).toBe(403)
        expect(response.request().postDataJSON().payload).toMatchObject({ id, revision: 1, editorOnly: true })
        await expect(page.getByRole("dialog", { name: "Compare translations" })).toHaveCount(0)
        await expect(reader(page)).toHaveCount(0)
        await expect(page.locator('.p-access [data-access="reviewer"]')).toBeVisible()
        await expect(page.locator("td.p-revision")).toHaveText("1")
        await button(page, title).click()
        await expect(reader(page).locator(".read-chapter")).toContainText(wait.text)
        await expect(launch).toHaveCount(0)
        await expect(button(reader(page), "Translate scene")).toHaveCount(0)
        await openFilters()
        await expect(quality).toHaveCount(0)
        expect(saves).toEqual([])
      } finally {
        await owner.close()
      }
    })
  })
})

test.describe("placeholder checks", () => {
  const longToken = "{" + "destination".repeat(11) + "}"
  function pending() {
    const [header, first, last] = work().split("\n").map((line) => JSON.parse(line))
    function pair(id: string, text: string, translation: string) {
      return {
        ...makeBlock("dialogue", text, "lia"), id,
        meta: { translations: { it: { text: translation, status: "draft" } } },
      }
    }
    first.blocks = [
      first.blocks[1],
      pair("greeting", "{name}, wait for {name}.", "Aspetta {ship}."),
      pair("order", "Signal %s at %d", "Segnale %d alle %s"),
      pair("extra", "Call twice.", "Chiama {name} due volte."),
      pair("valid", "%1$s at %2$d", "%2$d, %1$s"),
      ...Array.from({ length: 37 }, (_, i) => pair("alarm" + i, "Alarm " + i + " " + (i ? "{port}" : longToken), "Allarme " + i)),
    ]
    first.choices[0].label = "Board at {port}"
    first.choices[0].translations = { it: { text: "Imbarco", status: "draft" } }
    // Leave a partial report with matches. A search for the choice alone fits.
    last.blocks = Array.from({ length: 8 }, (_, i) => pair("dense" + i, "%%".repeat(32_000), "100%"))
    return [header, first, last].map((row) => JSON.stringify(row)).join("\n")
  }
  test.use({ pagedScript: pending() })

  test("read a long placeholder on a narrow screen and switch quality checks by keyboard", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
    await page.reload()
    await page.getByRole("button", { name: /^Night Watch/ }).click()
    await page.setViewportSize({ width: 320, height: 720 })
    await page.locator(".pg-toggle").click()
    await page.getByRole("tab", { name: "Text scénáře" }).click()
    const directory = page.locator(".pg-directory")
    await directory.getByRole("searchbox").fill("Alarm 0")
    const filters = page.getByRole("dialog", { name: "Filtry odstavců", exact: true })
    await button(directory, "Filtry odstavců").click()
    await filters.getByRole("combobox", { name: "Cílový jazyk" }).fill("it")
    await page.getByRole("option", { name: "it", exact: true }).click()
    const quality = filters.getByRole("button", { name: /Kontrola kvality/ })
    await quality.press("Enter")
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await expect(quality).toContainText("Neshoda zástupných výrazů")
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/placeholder-cs.png", animations: "disabled" })
    await button(filters, "Zobrazit výsledky").press("Enter")
    const problem = directory.locator(".pg-translation-issue")
    await expect(problem).toContainText("Chybí zástupný symbol · " + longToken)
    await expect(problem).toBeInViewport()
    expect(await problem.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/placeholder-long.png", animations: "disabled" })
    await button(directory, "Filtry odstavců").click()
    await quality.press("Enter")
    await page.keyboard.press("ArrowUp")
    await page.keyboard.press("Enter")
    await expect(quality).toContainText("Terminologické chyby")
    await button(filters, "Zobrazit výsledky").press("Enter")
    await expect(directory).toContainText("Glosář · 0")
    await expect(problem).toHaveCount(0)
    await button(directory, "Filtry odstavců").click()
    await quality.press("Enter")
    await page.keyboard.press("Home")
    await page.keyboard.press("Enter")
    await expect(quality).toContainText("Vypnuto")
    await button(filters, "Zobrazit výsledky").press("Enter")
    await expect(directory.locator(".pg-translation-check")).toHaveCount(0)
    await expect(directory.getByRole("option")).toContainText("Allarme 0")
  })

  test("find missing, extra and reordered placeholders, correct a choice and reopen the saved text", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    await open(page)
    const directory = reader(page).locator(".pg-directory")
    await reader(page).getByRole("tab", { name: "Script text" }).click()
    await button(directory, "Paragraph filters").click()
    const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
    await language(page).fill("it")
    await page.getByRole("option", { name: "it", exact: true }).click()
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/placeholder-filters.png", animations: "disabled" })
    await filters.getByRole("button", { name: /Quality checks/ }).click()
    await page.getByRole("option", { name: "Placeholder mismatch", exact: true }).click()
    await button(filters, "Show results").click()
    const rows = directory.getByRole("option")
    await expect(rows).toHaveCount(40)
    const warning = directory.getByRole("alert")
    await expect(warning).toContainText("Partial report")
    const report = directory.locator(".pg-translation-check")
    await expect(report).toContainText("Translations checked · 50")
    await expect(directory.locator(".pagination")).toContainText("1–40 / 41…")
    await expect(rows.first()).toContainText("Missing placeholder · {name} × 2")
    await expect(rows.first()).toContainText("+1")
    await expect(rows.nth(1)).toContainText("Keep unnumbered format codes in their original order.")
    await expect(rows.nth(2)).toContainText("Extra placeholder · {name}")
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/placeholder-partial.png", animations: "disabled" })
    await button(directory, "Next page of scenes").click()
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText("Choice 1")
    await expect(rows.first()).toContainText("Missing placeholder · {port}")
    const query = directory.getByRole("searchbox")
    await query.fill("Imbarco")
    await expect(warning).toHaveCount(0)
    await expect(report).toContainText("Translations checked · 1")
    await expect(rows.locator("mark")).toHaveText("Imbarco")
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "board")).toHaveValue("Imbarco")
    await choose(page, "board", "Final")
    await button(desk(page), "Save changes · 1").click()
    await expect(desk(page).getByRole("alert")).toContainText("placeholders")
    await expect(target(page, "board")).toHaveValue("Imbarco")
    await target(page, "board").fill("Imbarco a {port}")
    await choose(page, "board", "Final")
    await button(desk(page), "Save changes · 1").click()
    await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
    await expect(directory).toContainText("No placeholder mismatches in the checked translations.")
    await expect(rows).toHaveCount(0)
    await query.fill("")
    await expect(directory.locator(".pagination")).toContainText("1–40 / 40…")
    await expect(warning).toBeVisible()

    await page.reload()
    await open(page)
    await button(reader(page), "Translate scene").click()
    await desk(page).getByRole("searchbox").fill("Imbarco")
    await expect(target(page, "board")).toHaveValue("Imbarco a {port}")
    await expect(button(desk(page), "Translation status · board")).toContainText("Final")
  })
})

test.describe("whole glossary checks", () => {
  function denseGlossary() {
    const [header, first, last] = work().split("\n").map((line) => JSON.parse(line))
    // Each dense line is within the candidate budget on its own.
    header.project.glossary = Array.from({ length: 100 }, (_, i) => ({
      id: "phrase" + i, locale: "fr", source: "!".repeat(i + 1), target: "Bon",
      alternatives: [], notes: "", caseSensitive: false,
    }))
    first.blocks = ["Start " + "!".repeat(6000), "Middle " + "!".repeat(6000), "Tail !"].map((text, i) => ({
      ...makeBlock("action", text), id: "line" + i,
      meta: { translations: { fr: { text: i ? "Autre" : "Bon", status: i ? "draft" : "final" } } },
    }))
    return [header, first, last].map((row) => JSON.stringify(row)).join("\n")
  }
  test.use({ pagedScript: denseGlossary() })

  test("a partial glossary check cannot look clean and can be narrowed to the unseen translation", async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
    await page.reload()
    await page.getByRole("button", { name: /^Night Watch/ }).click()
    await button(page, "Přeložit scénu").click()
    await button(page, "Glosář").click()
    await page.setViewportSize({ width: 390, height: 812 })
    const glossary = page.getByRole("dialog", { name: "Glosář · fr", exact: true })
    await expect(glossary.locator(".lz-dictionary")).toBeVisible()
    const launch = button(glossary, "Zkontrolovat všechny termíny")
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/glossary-all-cs.png", animations: "disabled" })
    await expect(launch).toBeInViewport()
    await launch.press("Enter")
    const directory = page.locator(".pg-directory")
    const report = directory.locator(".pg-translation-check")
    const partial = directory.getByText("Výsledky nejsou úplné.", { exact: false })
    await expect(report).toContainText("Glosář · 100")
    await expect(report).toContainText("Zkontrolované překlady · 1")
    await expect(partial).toBeInViewport()
    await expect(directory).not.toContainText("Žádné výsledky")
    await expect(directory.getByRole("option")).toHaveCount(0)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/glossary-partial-cs.png", animations: "disabled" })

    const query = directory.getByRole("searchbox")
    await query.fill("Tail")
    const matches = directory.getByRole("option")
    await expect(matches).toHaveCount(1)
    await expect(matches.locator(".pg-term-issue")).toContainText("! → Bon")
    await expect(matches.locator("mark")).toHaveText("Tail")
    await expect(partial).toHaveCount(0)
    await query.fill("Start")
    await expect(directory).toContainText("V kontrolovaných překladech nejsou žádné terminologické chyby.")
    await expect(report).toContainText("Zkontrolované překlady · 1")
    await query.fill("Absent")
    await expect(directory).toContainText("Filtrům neodpovídá žádný přeložený text.")
    await expect(report).toContainText("Zkontrolované překlady · 0")
    await query.fill("")
    await expect(partial).toBeVisible()
    await button(directory, "Filtry odstavců").click()
    const filters = page.getByRole("dialog", { name: "Filtry odstavců", exact: true })
    const check = filters.getByRole("button", { name: /Kontrola kvality/ })
    await expect(check).toContainText("Terminologické chyby")
    await filters.locator(".select__trigger").first().click()
    await page.getByRole("option", { name: "Chybí", exact: true }).waitFor({ state: "detached" })
    await page.getByRole("option", { name: "Hotovo", exact: true }).click()
    await button(filters, "Zobrazit výsledky").click()
    await expect(directory).toContainText("V kontrolovaných překladech nejsou žádné terminologické chyby.")
    await button(directory, "Filtry odstavců").click()
    const locale = filters.getByRole("combobox", { name: "Cílový jazyk" })
    await locale.fill("de")
    await locale.press("Tab")
    await button(filters, "Zobrazit výsledky").click()
    await expect(report).toContainText("Glosář · 0")
    await expect(directory).toContainText("Pro tento jazyk")
    await button(directory, "Zrušit filtry").click()
    await expect(report).toHaveCount(0)
    await expect(matches).toHaveCount(2)
  })
})

const source = "Meridian here, {officer}."
const oldCall = "Ici le Meridian, {officer}."
const secondCall = "Le Méridien vous appelle, {officer}."
const bridge = "Ici le pont du Meridian, {officer}."
const manual = "Ici la vigie du Meridian, {officer}."
const notes = "Keep the vessel name in radio calls."

function memoryScript() {
  const project = makeProject("Radio checks", "Harbour office")
  project.id = "radio"
  project.characters = [
    { id: "lia", name: "Lia", color: "#72aca9", description: "" },
    { id: "ben", name: "Ben", color: "#9363e1", description: "" },
  ]
  project.glossary = [
    {
      id: "ship",
      locale: "fr",
      source: "Meridian",
      target: "Meridian",
      alternatives: ["Méridien"],
      notes,
      caseSensitive: true,
    },
  ]
  const approved = (id: string, text: string, speaker = "lia") => ({
    ...makeBlock("dialogue", source, speaker),
    id,
    meta: { translations: { fr: { text, status: "final" as const } } },
  })
  const first = project.scenes[0]
  first.id = "office"
  first.blocks = [{ ...makeBlock("dialogue", source, "lia"), id: "reply" }, approved("watch", oldCall)]
  const last = makeScene("The ferry")
  last.id = "ferry"
  last.blocks = [approved("port", secondCall), approved("bridge", bridge, "ben")]
  const head = { format: "plotema-script/1", sceneCount: 2, project: { ...project, scenes: [] } }
  return [head, first, last].map((row) => JSON.stringify(row)).join("\n")
}

test.describe("paged translation memory", () => {
  test.use({ pagedScript: memoryScript() })

  async function translate(page: Page) {
    await page.getByRole("button", { name: /^Radio checks Paged script/ }).click()
    await expect(reader(page).locator(".read-chapter")).toContainText(source)
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "watch")).toHaveValue(oldCall)
    return memoryFields(page)
  }

  function memoryFields(page: Page) {
    const memory = page.getByRole("dialog", { name: "Translation memory", exact: true })
    return {
      memory,
      openMemory: button(desk(page), "Translation memory · reply"),
      entry: memory.getByRole("textbox", { name: "Translation", exact: true }),
      affected: button(memory.locator(".pg-memory-term"), "Show matching entries · Meridian"),
      match: (text: string) => memory.getByRole("article").filter({ hasText: text }),
    }
  }

  test("block term search while the memory or another translation has unsaved edits", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { memory, openMemory, entry, affected } = await translate(page)
    await openMemory.click()
    await expect(affected).toBeEnabled()
    await entry.fill(manual)
    await expect(button(memory, "Apply changes")).toBeEnabled()
    await expect(affected).toBeDisabled()
    await page.setViewportSize({ width: 320, height: 720 })
    await affected.scrollIntoViewIfNeeded()
    await expect(affected).toBeInViewport()
    expect(await memory.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (process.env.PLOTEMA_GLOSSARY_SHOTS)
      await page.screenshot({ path: "target/glossary-disabled.png", animations: "disabled" })
    await page.setViewportSize({ width: 1440, height: 960 })
    await expect(entry).toHaveValue(manual)
    await button(memory, "Apply changes").click()
    await expect(target(page, "reply")).toHaveValue(manual)

    await button(desk(page), "Translation memory · watch").click()
    await expect(entry).toHaveValue(oldCall)
    await expect(affected).toBeDisabled()
    await button(memory, "Cancel").click()
    await expect(target(page, "reply")).toHaveValue(manual)
    await expect(target(page, "watch")).toHaveValue(oldCall)
    await button(desk(page), "Undo · reply").click()
    await openMemory.click()
    await expect(entry).toHaveValue("")
    await expect(affected).toBeEnabled()
  })

  test("find a memory term across the script and retain the queue when approving a translation", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { memory, openMemory, affected } = await translate(page)
    const requests: { lineFilter?: object }[] = []
    const actions: string[] = []
    page.on("request", (request) => {
      if (!request.url().endsWith("/api/call")) return
      const { action, payload } = request.postDataJSON()
      actions.push(action)
      if (action === "scriptPage") requests.push(payload)
    })
    await openMemory.click()
    await expect(affected).toBeEnabled()
    const matches = page.waitForResponse((response) =>
      response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptPage",
    )
    await affected.press("Enter")
    expect(await (await matches).json()).toMatchObject({ termSource: "Meridian" })
    await expect(memory).toHaveCount(0)
    await expect(desk(page)).toHaveCount(0)
    const panel = reader(page)
    const filter = panel.locator(".pg-active-filter")
    const results = panel.locator(".pg-list").getByRole("option")
    const query = panel.getByRole("searchbox")
    const term = { locale: "fr", termId: "ship" }
    await expect(filter).toContainText("Meridian")
    await expect(query).toHaveValue("")
    await expect(results).toHaveCount(4)
    expect(requests.at(-1)).toMatchObject({ text: true, query: "", lineFilter: term })
    const highlights = results.locator(".pg-excerpt:not(.pg-target-result) mark")
    await expect(highlights).toHaveText(Array(4).fill("Meridian"))

    const filters = page.getByRole("dialog", { name: "Paragraph filters", exact: true })
    await button(panel, "Paragraph filters").click()
    await expect(language(page)).toHaveValue("fr")
    await filters.locator(".select__trigger").first().click()
    await page.getByRole("option", { name: "Final", exact: true }).click()
    await button(filters, "Show results").click()
    await expect(results).toHaveCount(3)
    const approved = { ...term, translation: "final" }
    expect(requests.at(-1)?.lineFilter).toEqual(approved)
    await results.filter({ hasText: secondCall }).click()
    await expect(panel.locator(".read-chapter")).toContainText("The ferry")
    await button(panel, "Translate scene").click()
    await expect(target(page, "port")).toHaveValue(secondCall)
    await target(page, "port").fill(manual)
    await choose(page, "port", "Final")
    await button(desk(page), "Save changes · 1").click()
    await expect(panel.locator(".pg-head")).toContainText("Revision 2")
    await expect(filter).toContainText("Meridian")
    await expect(results).toHaveCount(3)
    await expect(results.filter({ hasText: manual })).toContainText("Final")
    expect(requests.at(-1)).toMatchObject({ revision: 2, lineFilter: approved })

    await query.fill("vigie")
    await expect(results).toHaveCount(1)
    await expect(results.locator(".pg-target-result")).toContainText(manual)
    expect(requests.at(-1)).toMatchObject({ query: "vigie", lineFilter: approved })
    await button(panel, "Paragraph filters").click()
    await language(page).fill("it")
    await language(page).press("Tab")
    await button(filters, "Show results").click()
    await expect.poll(() => requests.at(-1)?.lineFilter).toMatchObject({ locale: "it" })
    expect(requests.at(-1)?.lineFilter).not.toHaveProperty("termId")
    await expect(filter).not.toContainText("Meridian")
    await button(filter, "Clear filters").click()
    await expect(filter).toHaveCount(0)
    await expect(query).toHaveValue("vigie")
    const wholeProject = ["get", "openProject", "expandScript", "scriptTransfer"]
    expect(actions.filter((action) => wholeProject.includes(action))).toEqual([])
  })

  async function frenchTerm(page: Page) {
    await button(desk(page), "Glossary").click()
    const french = page.getByRole("dialog", { name: "Glossary · fr", exact: true })
    await french.locator(".lz-dictionary").getByRole("button").filter({ hasText: "Méridien" }).click()
    return page.getByRole("dialog", { name: "Edit term · fr", exact: true })
  }

  test("add a glossary term after a lost reply and check it in the selected language", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { memory, openMemory, entry } = await translate(page)
    const actions: string[] = []
    const reads: { id: string; revision: number; locale: string }[] = []
    const writes: object[] = []
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      actions.push(action)
      if (action === "scriptGlossary") reads.push(payload)
      if (action === "saveScriptTerm") {
        writes.push(payload)
        if (writes.length === 1) {
          expect((await route.fetch()).ok()).toBe(true)
          return route.abort("failed")
        }
      }
      await route.continue()
    })
    const selectLanguage = async (locale: string) => {
      await language(page).fill(locale)
      await language(page).press("Tab")
      await expect(language(page)).toHaveValue(locale)
    }
    await selectLanguage("it")
    await button(desk(page), "Glossary").click()
    const glossary = page.getByRole("dialog", { name: "Glossary · it", exact: true })
    await button(glossary, "Add term").click()
    const form = page.getByRole("dialog", { name: "Add term · it", exact: true })
    const save = button(form, "Save")
    const usage = "Use the Italian name in radio calls."
    await form.getByLabel("Source term").fill("Meridian")
    await form.getByLabel("Preferred translation").fill("Meridiano")
    await form.getByLabel("Accepted alternatives").fill("MERIDIANO")
    await expect(form.getByRole("alert")).toContainText("Each form must be unique")
    await expect(save).toBeDisabled()
    expect(writes).toHaveLength(0)
    await form.getByLabel("Accepted alternatives").fill("Meridian")
    await form.getByLabel("Usage notes").fill(usage)
    await save.click()
    await expect(form).toHaveCount(0)
    await expect(desk(page)).toHaveCount(0)
    await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
    expect(reads[0]).toEqual({ id: expect.any(String), revision: 1, locale: "it" })
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual(writes[0])
    expect(writes[0]).toEqual({
      ...reads[0],
      requestId: expect.any(String),
      term: {
        id: expect.any(String),
        locale: "it",
        source: "Meridian",
        target: "Meridiano",
        alternatives: ["Meridian"],
        notes: usage,
        caseSensitive: false,
      },
    })

    await button(reader(page), "Translate scene").click()
    await selectLanguage("it")
    await openMemory.click()
    await entry.fill("Qui la nave, {officer}.")
    const warning = memory.getByRole("status").filter({ hasText: "Expected term" })
    await expect(warning).toContainText("Meridian → Meridiano")
    await expect(memory.locator(".pg-memory-term")).toContainText(usage)
    await entry.fill("Qui il Meridian, {officer}.")
    await expect(button(memory, "Apply changes")).toBeEnabled()
    await expect(warning).toHaveCount(0)
    await button(memory, "Cancel").click()

    await selectLanguage("fr")
    await expect(target(page, "watch")).toHaveValue(oldCall)
    const edit = await frenchTerm(page)
    await expect(edit.getByLabel("Preferred translation")).toHaveValue("Meridian")
    await expect(edit.getByLabel("Accepted alternatives")).toHaveValue("Méridien")
    await expect(edit.getByLabel("Usage notes")).toHaveValue(notes)
    await expect(edit.getByRole("checkbox", { name: "Match case" })).toBeChecked()
    expect(reads.at(-1)).toEqual({ id: reads[0].id, revision: 2, locale: "fr" })
    expect(actions).toContain("scriptTranslationCheck")
    const wholeProject = ["get", "openProject", "save", "expandScript", "scriptTransfer"]
    expect(actions.filter((action) => wholeProject.includes(action))).toEqual([])
  })

  test("retry a glossary read and load the latest term after a conflicting removal", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await translate(page)
    let retry = true
    await page.route("**/api/call", async (route) => {
      const body = route.request().postDataJSON()
      if (body.action === "scriptGlossary" && retry) {
        retry = false
        return route.fulfill({ status: 503, json: { code: "storage" } })
      }
      if (body.action === "saveScriptTerm") {
        const { id, revision, locale } = body.payload
        const term = { id: "ship", locale, source: "Meridian", target: "Le Meridian", alternatives: ["Méridien"], notes, caseSensitive: true }
        const payload = { id, revision, locale, term, requestId: randomUUID() }
        expect((await route.fetch({ postData: { ...body, payload } })).ok()).toBe(true)
      }
      await route.continue()
    })
    await button(desk(page), "Glossary").click()
    await button(page, "Try again").click()
    await page.locator(".lz-dictionary button").filter({ hasText: "Méridien" }).click()
    await button(page, "Remove term").click()
    await button(page, "Delete").click()
    await expect(button(page, "Delete")).toBeDisabled()
    expect(JSON.parse(await page.getByLabel("Copy changes").inputValue())).toEqual({
      id: "radio", revision: 1, locale: "fr", removeId: "ship",
    })
    await button(page, "Load latest").click()
    await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
    await button(reader(page), "Translate scene").click()
    const edit = await frenchTerm(page)
    await expect(edit.getByLabel("Preferred translation")).toHaveValue("Le Meridian")
  })

  test.describe("draft recovery", () => {
    test.use({ managed: true })

    const scope = { id: "radio", revision: 1, locale: "fr" }
    const scene = { ...scope, sceneId: "office", position: 0, reconcile: true }
    const mine = "Keep the ship name in the captain's log."

    function access(owner: Page) {
      const origin = new URL(owner.url()).origin
      const admin = async (action: string, payload: object) => {
        const response = await owner.request.post(origin + "/api/call", {
          headers: { Origin: origin },
          data: { action, payload, username: users.admin.username },
        })
        expect(response.status(), action).toBe(200)
        return response.json()
      }
      const grant = async (enabled: boolean) => {
        const { id } = scope
        const { version } = await admin("projectAccess", { id })
        await admin("updateProjectAccess", {
          id, version, owner: users.admin.username,
          members: enabled ? [{ username: users.editor.username, access: "editor" }] : [],
        })
      }
      return { admin, grant }
    }

    const managed = test.extend<{ project: ReturnType<typeof access> }>({
      project: async ({ page, browser, signIn }, use) => {
        const owner = await browser.newPage()
        try {
          await signIn(owner, "admin")
          const project = access(owner)
          await project.grant(true)
          await page.bringToFront()
          await signIn(page, "editor")
          await button(page, "Radio checks").click()
          await button(reader(page), "Translate scene").click()
          await expect(target(page, "watch")).toHaveValue(oldCall)
          await use(project)
        } finally {
          await owner.close()
        }
      },
    })

    async function downloadDraft(page: Page) {
      const download = page.waitForEvent("download")
      await button(page, "Download draft").click()
      return JSON.parse(await readFile(await (await download).path(), "utf8"))
    }

    managed("protect a memory-only draft before the first check of the edit", async ({ page, project }) => {
      const { memory, openMemory, entry } = memoryFields(page)
      await openMemory.click()
      await expect(memory).toContainText(notes)
      // Hold the debounce until the access refresh has collected the local draft.
      await page.clock.install()
      await page.clock.pauseAt(new Date(Date.now() + 1000))
      await entry.fill(manual)
      expect(await page.evaluate(() =>
        ["beforeunload", "plotema:before-close"].map((type) =>
          window.dispatchEvent(new Event(type, { cancelable: true })),
        ),
      )).toEqual([false, false])
      await project.grant(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      await expect(button(page, "Download draft")).toBeAttached()
      await page.clock.resume()
      expect(await downloadDraft(page)).toEqual({
        ...scene, changes: [], memory: { lineId: "reply", text: manual },
      })
    })

    managed("undo and cancel clear temporary wording, but clearing a translation is still an edit", async ({
      page, project,
    }) => {
      const { memory, entry } = memoryFields(page)
      const open = button(desk(page), "Translation memory · watch")
      const leave = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))
      await open.click()
      await expect(entry).toHaveValue(oldCall)
      await entry.fill(manual)
      expect(await leave()).toBe(false)
      await button(memory, "Undo").click()
      await expect(entry).toHaveValue(oldCall)
      expect(await leave()).toBe(true)
      await entry.fill(manual)
      await button(memory, "Cancel").click()
      await expect(open).toBeFocused()
      expect(await leave()).toBe(true)
      await open.click()
      await entry.fill("")
      await project.grant(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      expect(await downloadDraft(page)).toEqual({
        ...scene, changes: [], memory: { lineId: "watch", text: "" },
      })
    })

    managed("keep both edits to the same line when a memory check is forbidden", async ({ page, project }) => {
      const { memory, openMemory, entry } = memoryFields(page)
      await target(page, "reply").fill(manual)
      await openMemory.click()
      await expect(entry).toHaveValue(manual)
      await expect(memory).toContainText(notes)
      const text = "Ici la passerelle du Meridian, {officer}."
      await project.grant(false)
      const denied = page.waitForResponse((response) => {
        if (!response.url().endsWith("/api/call")) return false
        const { action, payload } = response.request().postDataJSON()
        return action === "scriptTranslationCheck" && payload.text === text
      })
      await entry.fill(text)
      expect((await denied).status()).toBe(403)
      expect(await downloadDraft(page)).toEqual({
        ...scene,
        changes: [{ lineId: "reply", source, text: manual, status: "draft" }],
        memory: { lineId: "reply", text },
      })
    })

    managed("keep an edited term until its removal is confirmed", async ({ page, project }) => {
      const { terms: [term] } = await project.admin("scriptGlossary", scope)
      const edit = await frenchTerm(page)
      await edit.getByLabel("Usage notes").fill(mine)
      await button(edit, "Remove term").click()
      await expect(button(page, "Delete")).toBeVisible()
      await project.grant(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      expect(await downloadDraft(page)).toEqual({ ...scope, term: { ...term, notes: mine } })
      expect((await project.admin("scriptGlossary", scope)).terms).toEqual([term])
    })

    managed("keep a conflicting term and download the draft after access is revoked", async ({ page, project }) => {
      const { admin, grant } = project
      const edit = await frenchTerm(page)
      await edit.getByLabel("Usage notes").fill(mine)
      const { terms: [term] } = await admin("scriptGlossary", scope)
      const theirs = { ...term, notes: "Use the call sign on deck." }
      await admin("saveScriptTerm", { ...scope, requestId: randomUUID(), term: theirs })
      const conflict = page.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "saveScriptTerm",
      )
      await button(edit, "Save").click()
      expect((await conflict).status()).toBe(409)
      await expect(edit.getByRole("alert")).toBeVisible()
      await expect(button(edit, "Save")).toBeDisabled()
      await expect(edit.getByLabel("Usage notes")).toHaveValue(mine)
      const copy = edit.getByRole("textbox", { name: "Copy changes" })
      await expect(copy).toHaveAttribute("readonly", "")
      const draft = JSON.parse(await copy.inputValue())
      expect(draft).toEqual({ ...scope, term: { ...term, notes: mine } })

      await grant(false)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      expect(await downloadDraft(page)).toEqual(draft)
      expect((await admin("scriptGlossary", { ...scope, revision: 2 })).terms).toEqual([theirs])
    })
  })

  test("distinguish competing versions, check terms while typing and cancel without losing edits", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { memory, openMemory, entry, match } = await translate(page)
    await target(page, "reply").fill(manual)
    await openMemory.press("Enter")
    for (const [text, scene, id, context] of [
      [oldCall, "Harbour office", "watch", "Same context"],
      [secondCall, "The ferry", "port", "Same context"],
      [bridge, "The ferry", "bridge", "Different context"],
    ]) {
      await expect(match(text)).toContainText(scene)
      await expect(match(text)).toContainText(id)
      await expect(match(text)).toContainText("Revision 1")
      await expect(match(text)).toContainText(context)
    }
    await expect(button(memory, "Open a saved revision")).toHaveCount(0)
    await expect(entry).toHaveValue(manual)
    await expect(memory).toContainText(notes)
    const apply = button(memory, "Apply changes")
    await entry.fill("Ici le navire.")
    const missing = memory.getByRole("alert").filter({ hasText: "Missing placeholder" })
    const term = memory.getByRole("status").filter({ hasText: "Expected term" })
    await expect(missing).toContainText("Missing placeholder · {officer}")
    await expect(button(memory, "Apply changes")).toBeDisabled()
    await expect(term).toContainText("Meridian")
    await expect(apply).toBeDisabled()
    await entry.fill("Ici le navire, {officer}.")
    await expect(apply).toBeEnabled()
    await expect(missing).toHaveCount(0)
    await expect(term).toBeVisible()
    await expect(button(memory, "Apply changes")).toBeEnabled()
    await button(match(secondCall), "Use as draft").click()
    await expect(entry).toHaveValue(secondCall)
    await expect(apply).toBeEnabled()
    await expect(term).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(memory).toHaveCount(0)
    await expect(openMemory).toBeFocused()
    await expect(target(page, "reply")).toHaveValue(manual)
    await expect(target(page, "watch")).toHaveValue(oldCall)
    await expect(button(desk(page), "Save changes · 1")).toBeEnabled()
  })

  test("a newer revision invalidates suggestions without replacing the open draft", async ({
    page,
    browser,
    signIn,
  }) => {
    const peer = await browser.newPage()
    try {
      await signIn(page, "editor")
      await signIn(peer, "editor")
      await translate(peer)
      const { memory, openMemory, entry, match } = await translate(page)
      await target(page, "reply").fill(manual)
      await openMemory.click()
      await expect(match(oldCall)).toBeVisible()
      await target(peer, "watch").fill("Ici le navire, {officer}.")
      await button(desk(peer), "Save changes · 1").click()
      await expect(reader(peer).locator(".pg-head")).toContainText("Revision 2")
      const fresh = "Le Meridian attend, {officer}."
      await entry.fill(fresh)
      await expect(memory.getByRole("alert")).toContainText("A newer revision")
      await expect(memory.getByRole("article")).toHaveCount(0)
      await expect(memory.getByRole("button", { name: /Insert preferred term/ })).toHaveCount(0)
      await expect(button(memory, "Apply changes")).toBeDisabled()
      await expect(entry).toHaveValue(fresh)
      await expect(entry).toHaveAttribute("readonly", "")
      await button(memory, "Cancel").click()
      await expect(target(page, "reply")).toHaveValue(manual)
    } finally {
      await peer.close()
    }
  })

  test("apply an older approved version only as a draft and reopen it after saving", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const { memory, openMemory, entry, match } = await translate(page)
    await target(page, "watch").fill(manual)
    const save = button(desk(page), "Save changes · 1")
    await save.click()
    await expect(reader(page).locator(".pg-head")).toContainText("Revision 2")
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "watch")).toHaveValue(manual)
    const actions: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
    })
    await openMemory.click()
    await expect(match(secondCall)).toContainText("Revision 2")
    await expect(match(oldCall)).toHaveCount(0)
    await expect(match(manual)).toHaveCount(0)
    await expect(entry).toHaveValue("")
    await button(memory, "Open a saved revision").click()
    const versions = page.getByRole("dialog", { name: "Open a saved revision", exact: true })
    await versions.getByRole("button").filter({ hasText: "Revision 1" }).click()
    await expect(match(oldCall)).toContainText("Revision 1")
    await expect(match(oldCall)).toContainText("watch")
    await expect(entry).toHaveValue("")
    await button(match(oldCall), "Use as draft").click()
    await expect(entry).toHaveValue(oldCall)
    await button(memory, "Apply changes").click()
    await expect(target(page, "reply")).toHaveValue(oldCall)
    await expect(button(desk(page), "Translation status · reply")).toContainText("Draft")
    expect(actions).toContain("scriptTranslationMemory")
    expect(actions).toContain("scriptTranslationCheck")
    expect(
      actions.filter((s) => ["saveScriptTranslations", "scriptScene", "scriptRevisionScene"].includes(s)),
    ).toEqual([])
    await save.click()
    await expect(reader(page).locator(".pg-head")).toContainText("Revision 3")
    await button(reader(page), "Translate scene").click()
    await expect(target(page, "reply")).toHaveValue(oldCall)
    await expect(button(desk(page), "Translation status · reply")).toContainText("Draft")
    await expect(target(page, "watch")).toHaveValue(manual)
    expect(actions.filter((s) => ["get", "openProject", "save"].includes(s))).toEqual([])
    expect(actions.filter((s) => s === "saveScriptTranslations")).toHaveLength(1)
  })
})
