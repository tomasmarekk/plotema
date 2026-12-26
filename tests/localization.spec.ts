import { expect, type Page } from "@playwright/test"
import { type Project, makeChoice, makeProject, makeBlock } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}
async function open(page: Page, project: Project) {
  const p = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await expect(page.locator(".scene-title")).toHaveText(p.scenes[0].title)
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Localization").click()
  const desk = page.locator(".lz")
  await expect(desk).toBeVisible()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const read = () => request(page, "get", { id: p.id })
  return { desk, read }
}
const modal = (page: Page) => page.getByRole("dialog")

function sample() {
  const p = makeProject("Long watch", "Waiting room")
  const scene = p.scenes[0]
  p.characters = [{ id: "pilot", name: "Rae", color: "#5282ff", description: "Pilot" }]
  scene.blocks = [
    { ...makeBlock("dialogue", "Meridian here, {officer}.", "pilot"), timing: { durationMs: 1200 } },
    {
      ...makeBlock("dialogue", "Again.", "pilot"),
      meta: { translations: { fr: { text: "Encore.", status: "final" } } },
    },
    makeBlock("dialogue", "Again.", "pilot"),
    makeBlock("action", "Again."),
  ]
  scene.choices = [makeChoice(scene.id, "Start over")]
  return p
}
const input = (page: Page) => page.getByRole("textbox", { name: "Target text · fr" })
async function glossaryShot(page: Page, name: string) {
  if (!process.env.PLOTEMA_GLOSSARY_SHOTS) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/glossary-" + name + ".png", animations: "disabled" })
}

test("Czech paged glossary edits a term, reverses a removal and keeps the other language", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = sample()
  const term = {
    id: "ship", locale: "FR", source: "Meridian", target: "Méridien",
    alternatives: ["Le Méridien"], notes: "Ship name on radio", caseSensitive: true,
  }
  const other = { ...term, id: "vessel", locale: "fr-CA", notes: "Other locale" }
  project.glossary = [term, other]
  const { id } = await request(page, "createPagedScript", { project })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "cs", theme: "light" })))
  await page.reload()
  await button(page, project.title).click()
  const translate = button(page, "Přeložit scénu")
  await translate.click()
  const launch = button(page, "Glosář")
  await expect(page.locator(".pg-loc-list")).toBeVisible()
  await glossaryShot(page, "desk")
  await page.setViewportSize({ width: 390, height: 812 })
  await glossaryShot(page, "narrow")
  await launch.press("Enter")
  const list = page.getByRole("dialog", { name: "Glosář · fr", exact: true })
  const find = list.getByLabel("Hledat termín nebo překlad")
  const row = list.locator(".lz-dictionary button").filter({ hasText: "Meridian" })
  await expect(row).toHaveCount(1)
  await find.fill("ship name")
  await expect(row).toBeVisible()
  await find.press("Escape")
  await expect(launch).toBeFocused()
  await launch.press("Space")
  await row.press("Enter")
  const edit = page.getByRole("dialog", { name: "Upravit termín · fr", exact: true })
  const notes = edit.getByLabel("Poznámky k použití")
  await notes.fill("Volací znak lodi")
  await expect(edit.getByLabel("Povolené varianty")).toHaveValue("Le Méridien")
  await glossaryShot(page, "term")
  await notes.press("Escape")
  const discard = page.getByRole("dialog", { name: "Neuložené změny", exact: true })
  await expect(discard).toBeVisible()
  await button(discard, "Zrušit").press("Enter")
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Zrušit").click()
  await button(discard, "Zahodit").click()
  await row.click()
  await expect(notes).toHaveValue(term.notes)
  await notes.fill("Volací znak lodi")
  await button(edit, "Uložit").press("Enter")
  const header = page.locator(".pg-head")
  await expect(header).toContainText("2")
  await translate.click()
  await launch.click()
  await row.click()
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Odebrat termín").click()
  const confirm = page.getByRole("dialog", { name: "Odebrat tento termín z projektu?" })
  await button(confirm, "Zrušit").click()
  await expect(notes).toHaveValue("Volací znak lodi")
  await button(edit, "Odebrat termín").click()
  await button(confirm, "Smazat").click()
  const read = (revision: number) => request<{ terms: unknown[] }>(page, "scriptGlossary", { id, revision, locale: "fr" })
  await expect(header).toContainText("3")
  expect((await read(3)).terms).toEqual([])
  const undo = page.locator(".pg-wording").getByRole("button", { name: "Zpět", exact: true })
  await undo.click()
  await expect(header).toContainText("4")
  expect((await read(4)).terms).toEqual([{ ...term, notes: "Volací znak lodi" }])
  await button(page.locator(".pg-wording"), "Znovu").click()
  await expect(header).toContainText("5")
  expect((await read(5)).terms).toEqual([])
  const restored = await request(page, "compactScript", { id, revision: 5 })
  expect(restored.glossary).toEqual([other])
  expect(restored.scenes).toEqual(project.scenes)
})

test("format errors prevent approval, while speed limits and glossary forms remain open to judgment", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const field = input(page)
  await field.fill("Ici le navire.")
  const ok = button(desk, "Mark final")
  await expect(desk.locator(".lz-alerts")).toContainText("Missing placeholder · {officer}")
  await expect(ok).toBeDisabled()
  await button(desk, "Glossary").click()
  const form = modal(page)
  await button(form, "Add term").click()
  await form.getByLabel("Source term").fill("Meridian")
  await button(form, "Keep original spelling").click()
  await form.getByLabel("Accepted alternatives").fill("Méridien")
  await form.getByLabel("Usage notes").fill("Vessel name.")
  await button(form, "Save").click()
  await expect(form).toHaveCount(0)
  await expect(desk.locator(".lz-alerts")).toContainText("Expected term")
  await expect(desk.locator(".lz-terms")).toContainText("Vessel name.")
  await button(desk, "Quality checks").click()
  await form.getByLabel("Characters per second").fill("5")
  await form.getByLabel("Dialogue characters").fill("12")
  await button(form, "Run checks").click()
  await expect(desk.locator(".lz-alerts")).toContainText("Reading speed exceeded")
  await field.fill("Ici le Méridien, {officer}.")
  await expect(ok).toBeEnabled()
  await expect(desk.locator(".lz-alerts")).not.toContainText("Expected term")
  await expect(desk.locator(".lz-alerts")).toContainText("Character limit exceeded")
  await ok.click()
  await expect
    .poll(async () => (await read()).scenes[0].blocks[0].meta?.translations?.fr?.status)
    .toBe("final")
  expect((await read()).glossary?.[0].alternatives).toEqual(["Méridien"])
  await button(desk, "Translation actions").click()
  const file = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export issues CSV" }).click()
  const bytes = await (await file).createReadStream()
  let csv = ""
  for await (const part of bytes) csv += part.toString()
  expect(csv).toContain('"speed"')
  expect(csv).toContain('"length"')
  expect(csv).not.toContain("Vessel name.")
})

test("reuse only unambiguous exact-context translations and undo the operation without changing approval", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  await button(desk, "Reuse translations").click()
  const form = modal(page)
  await expect(form.locator(".lz-compare")).toHaveCount(1)
  await expect(form).toContainText("Encore.")
  await button(form, "Apply changes · 1").click()
  await expect(form).toHaveCount(0)
  const copies = async () => (await read()).scenes[0].blocks.map((b) => b.meta?.translations?.fr)
  await expect
    .poll(copies)
    .toEqual([
      undefined,
      { text: "Encore.", status: "final" },
      { text: "Encore.", status: "draft" },
      undefined,
    ])
  await page.keyboard.press("Control+z")
  await expect.poll(copies).toEqual([undefined, { text: "Encore.", status: "final" }, undefined, undefined])
  await desk.locator(".lz-list tbody tr").nth(2).getByText("Again.", { exact: true }).click()
  await expect(desk.locator(".lc-memory")).toContainText("Encore.")
  await button(desk, "Use as draft").first().click()
  await expect(input(page)).toHaveValue("Encore.")
  await input(page).press("Control+Enter")
  await expect(input(page)).toHaveValue("")
  await expect(desk.locator(".lz-nav")).toContainText("Action")
})

test("a previous saved revision can supply an approved translation after a rewrite", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const second = desk.locator(".lz-list tbody tr").nth(1)
  await second.getByText("Again.", { exact: true }).click()
  await input(page).fill("Renouveler.")
  await expect.poll(async () => (await read()).revision).toBeGreaterThan(1)
  await button(desk, "Quality checks").click()
  const form = modal(page)
  const prior = form.getByRole("combobox", { name: "Include a saved revision" })
  // Search as soon as the revision list mounts. A late default label must
  // never appear before the first query in a newly focused field.
  await prior.fill("#1")
  await expect(prior).toHaveValue("#1")
  await page.getByRole("option").filter({ hasText: "#1 · Long watch" }).click()
  await button(form, "Run checks").click()
  await expect(desk.locator(".lz-prior")).toContainText("Encore.")
  await expect(desk.locator(".lc-memory")).toContainText("Encore.")
  await button(desk, "Reuse translations").click()
  await button(form, "Apply changes · 1").click()
  await expect
    .poll(async () => (await read()).scenes[0].blocks[2].meta?.translations?.fr)
    .toEqual({ text: "Encore.", status: "draft" })
  expect((await read()).scenes[0].blocks[1].meta?.translations?.fr?.text).toBe("Renouveler.")
})

test("approve a cross-page selection while excluding a broken placeholder and unselected strings", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = sample()
  p.scenes[0].blocks = Array.from({ length: 44 }, (_, i) => ({
    ...makeBlock("action", "Wait " + (i + 1) + " {n}"),
    meta: {
      translations: {
        fr: { status: "draft" as const, text: "Attendre " + (i + 1) + (i === 42 ? "" : " {n}") },
      },
    },
  }))
  const { desk, read } = await open(page, p)
  const rows = desk.locator(".lz-list tbody tr")
  await rows.first().locator("label").click()
  await expect(rows.first().getByRole("checkbox")).toBeChecked()
  await button(desk.locator(".lz-list"), "Next page of matches").click()
  await expect(rows.first()).toContainText("Wait 41")
  await expect(desk.locator(".lz-actions")).toContainText("Selected · 1")
  // Enter the grid before moving into a checkbox. Directly focusing a child
  // on entry can race the grid restoring focus to its active row.
  await rows.first().focus()
  await page.keyboard.press("ArrowRight")
  await expect(rows.first().locator("td").first()).toBeFocused()
  for (const index of [1, 2]) {
    const row = rows.nth(index)
    const cell = row.locator("td").first()
    const checkbox = row.getByRole("checkbox")
    await page.keyboard.press("ArrowDown")
    await expect(cell).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(checkbox).toBeFocused()
    await page.keyboard.press("Space")
    await expect(checkbox).toBeChecked()
    await expect(desk.locator(".lz-actions")).toContainText("Selected · " + (index + 1))
    if (index === 1) {
      await page.keyboard.press("Shift+Tab")
      await expect(cell).toBeFocused()
    }
  }
  await button(desk, "Change status").click()
  const form = modal(page)
  await form.getByRole("button", { name: /Status/ }).click()
  await page.getByRole("option", { name: "Final", exact: true }).click()
  await expect(form.locator(".lz-compare")).toHaveCount(2)
  await button(form, "Apply changes · 2").click()
  const finals = async () =>
    (await read()).scenes[0].blocks.flatMap((b, i) =>
      b.meta?.translations?.fr?.status === "final" ? [i] : [],
    )
  await expect.poll(finals).toEqual([0, 41])
  await page.keyboard.press("Control+z")
  await expect.poll(finals).toEqual([])
})

test("keep the active translation visible when a stacked editor replaces the split view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 1440, height: 900 })
  const { desk } = await open(page, sample())
  const rows = desk.locator(".lz-list tbody tr")
  await rows.nth(2).getByText("Again.", { exact: true }).click()
  await expect(rows.nth(2)).toHaveAttribute("data-active", "true")
  await page.setViewportSize({ width: 390, height: 844 })
  const inView = () =>
    desk.locator('.lz-list tr[data-active="true"]').evaluate((row) => {
      const box = row.getBoundingClientRect()
      const area = row.closest(".table__scroll-container")!
      return (
        box.top >= area.querySelector("thead")!.getBoundingClientRect().bottom - 1 &&
        box.bottom <= area.getBoundingClientRect().bottom + 1
      )
    })
  await expect.poll(inView).toBe(true)
  await input(page).press("Control+Enter")
  await expect(rows.nth(3)).toHaveAttribute("data-active", "true")
  await expect.poll(inView).toBe(true)
})
