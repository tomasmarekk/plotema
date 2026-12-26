import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { example } from "../src/example"
import messages from "../src/messages.json" with { type: "json" }
import { wave } from "./wave"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function invoke<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}

async function enter(page: Page, project: Project) {
  const saved = await invoke(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")

  return saved
}

const dialog = (page: Page) => page.getByRole("dialog")
const field = (page: Page) => dialog(page).getByRole("textbox", { name: "Go to" })

const side = (p: Page) => p.getByRole("complementary", { name: "References" })
const heading = (p: Page) => side(p).locator(".ref-heading h2")
const line = (p: Page, i: number) => p.locator(".manuscript textarea[id^='b-']").nth(i)
const refLine = (p: Page, i: number) => side(p).locator(".rsheet-line textarea").nth(i)
const tab = (p: Page, name: string) => side(p).getByRole("tab", { name, exact: true })
async function alongside(p: Page, query: string) {
  await p.keyboard.press("Control+g")
  await field(p).fill(query)
  await field(p).press("Control+Enter")
  await expect(dialog(p)).toHaveCount(0)
  await expect(side(p)).toBeVisible()
}
async function revision(p: Page, n: number) {
  await button(side(p), "Open a saved revision").click()
  await dialog(p)
    .locator(".ref-versions button")
    .filter({ hasText: "Revision " + n })
    .click()
  await expect(side(p).locator(".ref-current")).toContainText("Read only")
  await expect(side(p).locator(".ref-byline")).toBeVisible()
}

test("open reference tabs keep the active profile and scroll through a script round trip", async ({ page, signIn }) => {
  await signIn(page, "editor")
  await enter(page, example())
  await alongside(page, "#2")
  await alongside(page, "Mara Vale")
  await expect(heading(page)).toHaveText("Mara Vale")
  const scroll = side(page).locator(".reference-scroll")
  await scroll.evaluate((node) => { node.scrollTop = 122 })
  await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(122)
  const expand = "Switch to paged script"
  const compact = "Switch to full editor"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await button(page, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(122)
  await expect(side(page).getByRole("tab")).toHaveCount(2)
  await tab(page, "A Familiar Voice").click()
  await expect(heading(page)).toHaveText("A Familiar Voice")
})

test("a profile stays open while writing and retains its tab, selection and scroll", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  const input = line(page, 2)
  await input.focus()
  await input.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(3, 14))
  await alongside(page, "Mara Vale")
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect(tab(page, "Mara Vale").locator(".ellipsis")).toBeVisible()
  await expect(input).toBeFocused()
  expect(await input.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])).toEqual([
    3, 14,
  ])
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  const description = side(page).getByRole("textbox", { name: "Reference text · Description" })
  await description.fill("Searches for the ship each morning.")
  const scroll = side(page).locator(".reference-scroll")
  await scroll.evaluate((e) => {
    e.scrollTop = 122
  })
  await expect.poll(() => scroll.evaluate((e) => e.scrollTop)).toBe(122)
  await alongside(page, "#2")
  await expect(heading(page)).toHaveText("A Familiar Voice")
  await tab(page, "Mara Vale").click()
  await expect.poll(() => scroll.evaluate((e) => e.scrollTop)).toBe(122)
  await expect(description).toHaveValue("Searches for the ship each morning.")
  await alongside(page, "Mara Vale")
  await expect(side(page).getByRole("tab")).toHaveCount(2)
  await page.keyboard.press("Control+\\")
  await expect(side(page)).toHaveCount(0)
  await button(page, "Toggle split view").click()
  await expect(tab(page, "Mara Vale")).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Control+s")
  const get = () => invoke(page, "get", { id: original.id })
  await expect
    .poll(async () => (await get()).characters[0].description)
    .toBe("Searches for the ship each morning.")
  expect((await get()).scenes).toEqual(original.scenes)
})

test("both panes share undo and save without redirecting the main editor or approvals", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const original = await enter(page, example())
  await line(page, 0).fill("Wind moves the glass.")
  await alongside(page, "#2")
  await expect(heading(page)).toHaveText("A Familiar Voice")
  await refLine(page, 1).fill("You came back.")
  await refLine(page, 1).press("Control+z")
  await expect(refLine(page, 1)).toHaveValue(original.scenes[1].blocks[1].text)
  await expect(line(page, 0)).toHaveValue("Wind moves the glass.")
  await expect(refLine(page, 1)).toBeFocused()
  await page.keyboard.press("Control+Shift+z")
  await expect(refLine(page, 1)).toHaveValue("You came back.")
  await expect(refLine(page, 1)).toBeFocused()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await button(side(page), "Swap views").click()
  await expect(page.locator(".scene-title")).toHaveText("A Familiar Voice")
  await expect(heading(page)).toHaveText("The Night Watch")
  await refLine(page, 2).fill("Did you hear the bell?")
  await refLine(page, 2).press("Control+Enter")
  await expect(dialog(page)).toHaveCount(0)
  await expect(line(page, 1)).toHaveValue("You came back.")
  await refLine(page, 2).press("Control+s")
  const saved = () => invoke(page, "get", { id: original.id })
  await expect.poll(async () => (await saved()).scenes[0].blocks[2].text).toBe("Did you hear the bell?")
  const { scenes } = await saved()
  expect(scenes[0].blocks[2].meta).toMatchObject({ status: "review", voice: "pickup" })
  expect(scenes[0].blocks[0].text).toBe("Wind moves the glass.")
  expect(scenes[1].blocks[1].text).toBe("You came back.")
  expect(scenes.slice(2)).toEqual(original.scenes.slice(2))
})

test("an older scene and its speaker use one saved revision while the draft remains live", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const old = await invoke(page, "save", { project: example() })
  old.characters[0].name = "Mara Grey"
  old.scenes[1].blocks[0].text = "What did I leave on shore?"
  const now = await enter(page, old)
  await alongside(page, "#2")
  await expect(refLine(page, 0)).toHaveValue("What did I leave on shore?")
  await revision(page, old.revision)
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await expect(side(page)).toContainText("What did you leave in my coat")
  await side(page).locator(".rsheet-actor").first().click()
  await expect(heading(page)).toHaveText("Mara Vale")
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await button(side(page), "Open live draft").click()
  await expect(heading(page)).toHaveText("Mara Grey")
  await expect(side(page).getByRole("tab")).toHaveCount(4)
  await tab(page, "A Familiar Voice").click()
  await expect(refLine(page, 0)).toHaveValue("What did I leave on shore?")
  expect(await invoke(page, "get", { id: now.id })).toEqual(now)
})

test("a missing record in an older version does not borrow its new values", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const first = await invoke(page, "save", { project: example() })
  first.characters.push({
    id: "pilot",
    name: "Nia Forrester",
    description: "A keeper on the island.",
    color: "#7297d1",
  })
  await enter(page, first)
  await button(page, "Open alongside · Nia Forrester").click()
  await expect(heading(page)).toHaveText("Nia Forrester")
  await revision(page, first.revision)
  await expect(side(page)).toContainText("This record is missing from this version.")
  await expect(side(page)).not.toContainText("A keeper on the island.")
  await button(side(page), "Open live draft").click()
  await expect(heading(page)).toHaveText("Nia Forrester")
  await button(side(page), "Close reference").click()
  await expect(side(page)).toContainText("This record is missing")
  await button(side(page), "Close reference").click()
  await expect(side(page)).toHaveCount(0)
})

test("references resize and stack without losing selection or replacing the main view", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const saved = await enter(page, example())
  await button(page, "Toggle split view").click()
  await button(side(page), "Add a reference").click()
  await field(page).fill("The Logbook")
  await field(page).press("Enter")
  await expect(heading(page)).toHaveText("The Logbook")
  const separator = page.getByRole("separator", { name: "References" })
  const width = Number(await separator.getAttribute("aria-valuenow"))
  await separator.press("ArrowRight")
  await expect(separator).toHaveAttribute("aria-valuenow", String(width - 12))
  await button(side(page), "Stack vertically").click()
  await expect(separator).toHaveAttribute("aria-orientation", "horizontal")
  await button(side(page), "Side by side").click()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(separator).toHaveAttribute("aria-orientation", "horizontal")
  await expect(heading(page)).toBeVisible()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  expect(await side(page).evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await page.setViewportSize({ width: 1480, height: 940 })
  await expect(separator).toHaveAttribute("aria-orientation", "vertical")
  await button(side(page), "Open in main view").click()
  await expect(page.locator(".scene-title")).toHaveText("The Logbook")
  await button(page, "Go back").click()
  await expect(page.locator(".scene-title")).toHaveText("The Night Watch")
  await page.locator(".workbench-bar").getByRole("tab", { name: "Timing", exact: true }).click()
  await page.setViewportSize({ width: 390, height: 700 })
  const monitor = page.locator(".tc-main")
  await expect(monitor).toBeVisible()
  expect(await monitor.evaluate((node) => node.clientHeight)).toBeGreaterThanOrEqual(135)
  await expect(page.locator(".tc-deck")).toHaveCSS("overflow-y", "auto")
  await expect(heading(page)).toHaveText("The Logbook")
  expect(await invoke(page, "get", { id: saved.id })).toEqual(saved)
})

test("opening a delayed reference keeps the manuscript and dock at their final width", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, example())
  const widths = () =>
    page
      .locator(".center-pane")
      .evaluate((center) =>
        [".page-scroll", ".graph-canvas"].map((selector) => center.querySelector(selector)!.clientWidth),
      )
  await expect(page.locator(".dock .graph-canvas")).toBeVisible()
  const before = await widths()
  // Sample every resize delivery. Checking only the endpoints misses a
  // brief expansion between removing the inspector and opening the sheet.
  const probe = await page.locator(".center-pane").evaluateHandle((center) => {
    const observed: number[] = []
    const watch = new ResizeObserver((entries) => {
      for (const entry of entries) observed.push(entry.target.clientWidth, Math.round(entry.contentRect.width))
    })
    watch.observe(center)
    return () => {
      watch.disconnect()
      return observed
    }
  })
  let resume!: () => void
  const ready = new Promise<void>((resolve) => (resume = resolve))
  await page.route("**/assets/References-*.js", async (route) => {
    await ready
    await route.continue()
  })
  let loading: number[]
  try {
    await page.keyboard.press("Control+g")
    await field(page).fill("#2")
    await Promise.all([page.waitForRequest("**/assets/References-*.js"), field(page).press("Control+Enter")])
    await expect(page.locator(".workspace-pair > .resizer")).toBeVisible()
    loading = await widths()
  } finally {
    resume()
  }
  await expect(side(page)).toBeVisible()
  expect(loading).not.toEqual(before)
  expect(await widths()).toEqual(loading)
  const observed = await probe.evaluate(async (read) => {
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    return read()
  })
  await probe.dispose()
  expect(observed).toContain(loading[0])
  expect(observed.filter((width) => width !== before[0] && width !== loading[0])).toEqual([])
})

const pagedWriter = (p: Page) => p.getByRole("dialog", { name: "Edit scene", exact: true })
async function writeInPages(page: Page) {
  const expand = "Switch to paged script"
  await button(page, "File").click()
  await page.getByRole("menuitem", { name: expand }).click()
  await button(page.getByRole("dialog", { name: expand }), expand).click()
  await button(page, "Edit scene").click()
  await expect(pagedWriter(page)).toBeVisible()
}

async function pickReference(page: Page, mode: string, query: string, title: string) {
  const chooser = page.getByRole("dialog", { name: "Add a reference" })
  await chooser.getByRole("tab", { name: mode, exact: true }).click()
  await chooser.getByRole("searchbox").fill(query)
  await chooser.locator(".sw-ref-results button").filter({ hasText: title }).first().click()
  await expect(chooser).toHaveCount(0)
  await expect(heading(page)).toHaveText(title)
}

function longWatch() {
  const project = makeProject("A watch in two acts", "The Night Watch")
  const mara = example().characters[0]
  project.characters = [mara]
  const acts = ["Before the storm", "After the storm"]
  project.scenes = Array.from({ length: 42 }, (_, i) => ({
    ...makeScene(i ? "Watch " + (i + 1) : "The Night Watch"),
    heading: "EXT. PIER " + (i + 1) + " - NIGHT",
    section: acts[i < 40 ? 0 : 1],
    blocks: [makeBlock("action", "The bell sounds at post " + (i + 1) + ".")],
  }))
  project.outline = acts.map((title, i) => ({
    type: "group",
    kind: "act",
    title,
    id: "watch-" + i,
    summary: "",
    children: project.scenes.filter((s) => s.section === title).map(({ id }) => ({ type: "scene", id })),
  }))
  project.scenes[41].blocks.push({
    ...makeBlock("dialogue", "We left at moonrise. Meet us at moonrise by the pier."),
    speaker: mara.id,
  })
  return project
}

for (const mode of ["Full", "Paged"]) {
  test("cross an act boundary, consult the speaker and export a selected edit · " + mode, async ({
    page,
    signIn,
  }) => {
    await signIn(page, "editor")
    const paged = mode === "Paged"
    const project = longWatch()
    const target = project.scenes[41].blocks[1]
    const script = page.locator(paged ? ".script-browser" : ".script-pane")
    if (paged) {
      await invoke(page, "createPagedScript", { project })
      await button(page, "Refresh projects").click()
      await button(page, project.title).click()
      await script.locator(".pg-list").getByRole("option").filter({ hasText: "Watch 40" }).click()
      await expect(script.locator(".pg-scroll")).toHaveAccessibleName("Watch 40")
    } else {
      await enter(page, project)
      await button(script, "Script view").click()
      await page.getByRole("menuitem", { name: "Continuous script" }).click()
      await page.keyboard.press("Control+g")
      await field(page).fill("#40")
      await field(page).press("Enter")
      await expect(script.locator(".manuscript .scene-title")).toHaveText("Watch 40")
    }
    const next = button(script, "Next scene")
    await expect(next).toBeEnabled()
    await next.press("Enter")
    if (paged) await expect(script.locator(".pg-scroll")).toHaveAccessibleName("Watch 41")
    else await expect(script.locator(".manuscript .scene-title")).toHaveText("Watch 41")
    const input = page.locator((paged ? "#scene-write-" : "#b-") + target.id)
    const find = async (term: string, count: number) => {
      const search = page.locator(".fs-dialog")
      await expect(search).toBeVisible()
      await search.getByLabel("Search script").fill(term)
      await expect(search.locator(".fs-hit")).toHaveCount(count)
      if (count === 2) await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
      await expect(input).toBeFocused()
    }
    if (paged) await expect(button(script, "Search project")).toBeEnabled()
    await page.keyboard.press("Control+k")
    await find("moonrise", 2)
    const start = target.text.lastIndexOf("moonrise")
    const range = [start, start + "moonrise".length]
    const selection = () =>
      input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
    await expect.poll(selection).toEqual(range)
    if (paged) {
      await page.keyboard.press("Control+Backslash")
      await pickReference(page, "Characters", "Mara", "Mara Vale")
    } else await alongside(page, "Mara Vale")
    await expect(heading(page)).toHaveText("Mara Vale")
    await expect(side(page)).toContainText("Lighthouse keeper")
    await button(side(page), "Open in main view").click()
    if (paged) {
      const cast = page.locator(".sk-catalog")
      await expect(cast.getByLabel("Name", { exact: true })).toHaveValue("Mara Vale")
      await button(cast.locator(".sk-top"), "Close").click()
      await expect(cast).toHaveCount(0)
    } else {
      await expect(page.locator(".cast-roster")).toContainText("Mara Vale")
      await button(page, "Go back").click()
    }
    await expect(input).toBeFocused()
    await expect.poll(selection).toEqual(range)
    await page.keyboard.press("Control+Backslash")
    await expect(side(page)).toHaveCount(0)
    await expect(input).toBeFocused()
    await expect.poll(selection).toEqual(range)
    const edited = "We left at moonrise. Meet us at sunrise by the pier."
    await page.keyboard.insertText("sunrise")
    await expect(input).toHaveValue(edited)
    await page.keyboard.press("Control+s")
    if (paged) await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
    else {
      const saved = () => invoke(page, "get", { id: project.id })
      await expect.poll(async () => (await saved()).scenes[41].blocks[1].text).toBe(edited)
    }

    await page.reload()
    await button(page, project.title).click()
    await expect(script).toBeVisible()
    if (paged) await button(script, "Search project").click()
    else await page.keyboard.press("Control+k")
    await find("sunrise", 1)
    await expect(input).toHaveValue(edited)
    if (paged) {
      await button(pagedWriter(page), "Read script").click()
      await button(script.locator(".pg-head"), "File").click()
      await page.getByRole("menuitem", { name: "Read", exact: true }).click()
    } else await button(page, "Read").click()
    const reader = page.locator(".readthrough")
    await button(reader, "Export").click()
    const download = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: "Fountain (.fountain)", exact: true }).click()
    const text = await readFile(await (await download).path(), "utf8")
    expect(text).toContain(edited)
    expect(text).not.toContain(target.text)
    for (const scene of project.scenes) expect(text).toContain(scene.blocks[0].text)
  })
}

test("paged references follow drafts, preserve old wording and swap without losing the saved scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await alongside(page, "#5")
  await writeInPages(page)
  const writer = pagedWriter(page)
  const first = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  const other = writer.locator("#scene-write-" + project.scenes[4].blocks[0].id)
  await expect(heading(page)).toHaveText("The Reef")
  await first.fill("The lens flickers.")
  await button(side(page), "Swap views").click()
  await expect(other).toHaveValue(project.scenes[4].blocks[0].text)
  await expect(refLine(page, 0)).toHaveValue("The lens flickers.")
  await button(side(page), "Swap views").click()
  await expect(first).toHaveValue("The lens flickers.")
  await expect(heading(page)).toHaveText("The Reef")
  await button(side(page), "Add a reference").click()
  const chooser = page.getByRole("dialog", { name: "Add a reference" })
  const results = chooser.locator(".sw-ref-results button")
  await expect(results).toHaveCount(project.scenes.length)
  const search = chooser.getByRole("searchbox")
  // Measure filtering after the entrance transform has settled. A quick
  // result can arrive while the dialog is still moving into position.
  await chooser.evaluate(async (dialog) => {
    const overlay = dialog.closest(".modal__container")
    await Promise.all(overlay?.getAnimations().map((animation) => animation.finished) ?? [])
  })

  const before = await search.evaluate((e) => e.getBoundingClientRect().top)
  await search.fill("Night Watch")
  await expect(results).toHaveCount(1)
  await expect.poll(() => search.evaluate((e) => e.getBoundingClientRect().top)).toBeCloseTo(before, 0)
  await results.first().click()
  await expect(heading(page)).toHaveText("The Night Watch")
  await expect(refLine(page, 0)).toHaveValue("The lens flickers.")
  await refLine(page, 0).fill("The lens slows down.")
  await expect(first).toHaveValue("The lens slows down.")
  await button(writer, "Undo").click()
  await expect(first).toHaveValue("The lens flickers.")
  await refLine(page, 0).press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await expect(refLine(page, 0)).toBeFocused()
  await revision(page, 2)
  await expect(side(page)).toContainText("Fog swallows")
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await tab(page, "The Reef").click()
  await button(side(page), "Swap views").click()
  await expect(other).toHaveValue(project.scenes[4].blocks[0].text)
  await expect(heading(page)).toHaveText("The Night Watch")
  await expect(side(page)).toContainText("The lens flickers.")
  await button(side(page), "Stack vertically").click()
  await expect(page.locator(".sw-reference")).toHaveAttribute("data-stack", "true")
  await button(side(page), "Side by side").click()
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(page.locator(".sw-reference")).toHaveAttribute("data-stack", "true")
  for (const node of [writer.locator(".sw-head"), writer.locator(".sw-main"), side(page)]) {
    expect(await node.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await button(writer, "Read script").click()
  const compact = "Switch to full editor"
  await button(page, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await expect(refLine(page, 0)).toHaveValue("The lens flickers.")
  await tab(page, "The Night Watch · Revision 2").click()
  await expect(side(page)).toContainText("Fog swallows")
})

test("paged references search text, profiles and media while preserving an unsaved draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const doc = example()
  const audio = await invoke<object>(page, "putAsset", { mime: "audio/wav", base64: wave() })
  doc.assets = [
    { ...audio, id: "guide", name: "Station guide", description: "Pickup from booth B" } as NonNullable<
      Project["assets"]
    >[number],
  ]
  doc.scenes[0].blocks[2].timing = { audioId: "guide" }
  const project = await enter(page, doc)
  await writeInPages(page)
  const writer = pagedWriter(page)
  const line = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  await line.fill("The wick goes out.")
  await line.press("Control+Backslash")
  await pickReference(page, "Characters", "Eli", "Eli Ward")
  await button(side(page), "Open in main view").click()
  const cast = page.locator(".sk-catalog")
  await cast.getByLabel("Name", { exact: true }).fill("Elias Ward")
  await button(cast, "Save").click()
  await expect(heading(page)).toHaveText("Elias Ward")
  await expect(line).toHaveValue("The wick goes out.")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "Script text", "wrong side of the reef", "The Reef")
  await expect(side(page).locator('[data-highlight="true"]')).toContainText("wrong side")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "Assets", "Station", "Station guide")
  await expect(side(page)).toContainText("Pickup from booth B")
  await expect(side(page)).toContainText("3.000 s · 8 kHz · 1 ch")
  await expect(side(page).locator(".ar-wave svg path")).toHaveAttribute("d", /.+/)
  const player = side(page).locator("audio")
  await expect
    .poll(() => player.evaluate((node: HTMLAudioElement) => node.hidden || node.duration === 3))
    .toBe(true)
  if (await player.isHidden()) await expect(side(page)).toContainText("Playback unavailable on this device")
  else await expect.poll(() => player.evaluate((node: HTMLAudioElement) => node.duration)).toBe(3)
  await side(page).getByRole("slider").press("End")
  await expect(side(page).locator(".ar-clock")).toContainText("00:03.000 / 00:03.000")
  await line.press("Control+Backslash")
  await expect(side(page)).toHaveCount(0)
  await line.press("Control+Backslash")
  await expect(heading(page)).toHaveText("Station guide")
  await line.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await button(writer, "Read script").click()
  const saved = await invoke<{ scene: Project["scenes"][number]; speakers: Record<string, string> }>(
    page,
    "scriptScene",
    {
      id: project.id,
      revision: 4,
      position: 0,
      sceneId: project.scenes[0].id,
    },
  )
  expect(saved.scene.blocks[0].text).toBe("The wick goes out.")
  expect(saved.speakers.eli).toBe("Elias Ward")
  expect(saved.scene.blocks[2].timing?.audioId).toBe("guide")
})

test("a paged writer opens the speaking cast, story beats and their parent without leaving the scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await writeInPages(page)
  const writer = pagedWriter(page)
  await button(writer, "Open alongside · Eli Ward").click()
  await expect(heading(page)).toHaveText("Eli Ward")
  const input = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  await input.fill("Someone is watching from the gallery.")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "World", "caller verify", "Verify the caller")
  await side(page).locator(".ref-link").filter({ hasText: "The distress call" }).first().click()
  await expect(heading(page)).toHaveText("The distress call")
  await expect(side(page)).toContainText("Break the silence")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "World", "north point", "North Point")
  await revision(page, 1)
  await expect(heading(page)).toHaveText("North Point")
  await expect(input).toHaveValue("Someone is watching from the gallery.")
  await button(writer, "Undo").click()
  await expect(input).toHaveValue(project.scenes[0].blocks[0].text)
})

test("translated scene actions fit beside a reference and after stacking", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await invoke(page, "save", { project: example() })
  await invoke(page, "expandScript", { id: project.id, revision: 1 })
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "de", theme: "light" })),
  )
  await page.reload()
  const labels = messages.ui
  await button(page, project.title).click()
  await button(page, labels.pgWrite.de).click()
  const writer = page.locator(".scene-writer")
  await button(writer, labels.refToggle.de).click()
  const dialog = page.getByRole("dialog", { name: labels.refChoose.de })
  await dialog.getByRole("tab", { name: labels.characters.de, exact: true }).click()
  const search = dialog.getByRole("searchbox")
  await search.fill("Eli Ward")
  await expect(dialog.locator(".sw-ref-results button")).toHaveCount(1)
  await search.press("Enter")
  await expect(writer.locator(".ref-heading h2")).toHaveText("Eli Ward")

  const tools = writer.getByRole("toolbar", { name: labels.stBar.de })
  for (const width of [1024, 390, 320, 1440]) {
    await page.setViewportSize({ width, height: 744 })
    await expect(writer.locator(".sw-reference")).toHaveAttribute("data-stack", String(width < 820))
    await expect(button(tools, labels.wtTitle.de)).toBeVisible()
    await expect(button(tools, labels.delete.de)).toBeVisible()
    await expect(button(tools, labels.projectSearch.de)).toBeInViewport({ ratio: 1 })
    const header = writer.locator(".sw-head")
    await expect(button(header, labels.save.de)).toBeInViewport({ ratio: 1 })
    await expect(header.getByRole("button").last()).toBeInViewport({ ratio: 1 })
    await expect.poll(() => header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect
      .poll(() =>
        writer
          .locator(".sw-center, .sw-tools")
          .evaluateAll((nodes) => Math.max(...nodes.map((node) => node.scrollWidth - node.clientWidth))),
      )
      .toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 390, height: 820 })
  await button(writer, labels.refChoose.de).click()
  await dialog.getByRole("tab", { name: labels.scenes.de, exact: true }).click()
  await search.fill("The Reef")
  await dialog.locator(".sw-ref-results button").filter({ hasText: "The Reef" }).first().click()
  const draft = writer.locator(".rsheet-line textarea").first()
  const footer = writer.locator(".sw-foot")
  const height = await footer.evaluate((node) => node.clientHeight)
  await draft.fill("The light is gone.")
  const pending = button(footer, labels.refPane.de + " · The Reef")
  await expect(pending).toBeVisible()
  await expect.poll(() => footer.evaluate((node) => node.clientHeight)).toBe(height)
  await expect.poll(() => pending.locator(".ellipsis").evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1)
  await draft.press("Control+Backslash")
  await pending.press("Enter")
  await expect(draft).toHaveValue("The light is gone.")
})

async function paired(page: Page) {
  const project = await enter(page, example())
  await alongside(page, "#5")
  await writeInPages(page)
  const writer = pagedWriter(page)
  await expect(heading(page)).toHaveText("The Reef")
  const main = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  const other = refLine(page, 0)
  await main.fill("The lens freezes.")
  await other.focus()
  await expect(button(writer, "Undo")).toBeDisabled({ timeout: 3000 })
  await other.press("Control+z")
  await expect(main).toHaveValue("The lens freezes.")
  const top = () => other.evaluate((node) => node.getBoundingClientRect().top)
  const before = await top()
  await other.fill("The light is gone.")
  await expect.poll(top).toBeCloseTo(before, 0)
  const stored = async (position: number, revision: number) => {
    const sceneId = project.scenes[position].id
    const saved = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
      id: project.id,
      sceneId,
      position,
      revision,
    })
    return saved.scene.blocks[0].text
  }
  return { writer, main, other, project, stored }
}

test("swap two unsaved scenes, retain each undo stack and return to the visible scene", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  const reef = writer.locator("#scene-write-" + project.scenes[4].blocks[0].id)
  const swap = button(side(page), "Swap views")
  await swap.click()
  await expect(reef).toHaveValue("The light is gone.")
  await expect(reef).toBeFocused()
  await expect(heading(page)).toHaveText("The Night Watch")
  await expect(other).toHaveValue("The lens freezes.")
  await expect(writer.locator(".sw-number")).toHaveText("5")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "Script text", "scrapes in the lock", "Footsteps Below")
  await expect(swap).toBeDisabled()
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await tab(page, "The Night Watch").click()
  await other.press("Control+z")
  await expect(other).toHaveValue(project.scenes[0].blocks[0].text)
  await expect(reef).toHaveValue("The light is gone.")
  await other.press("Control+y")
  await reef.press("Control+z")
  await expect(reef).toHaveValue(project.scenes[4].blocks[0].text)
  await expect(other).toHaveValue("The lens freezes.")
  await reef.press("Control+y")
  await swap.click()
  await expect(main).toHaveValue("The lens freezes.")
  await expect(other).toHaveValue("The light is gone.")
  expect(await stored(4, 2)).toBe(project.scenes[4].blocks[0].text)
  expect(await stored(0, 2)).toBe(project.scenes[0].blocks[0].text)
  await swap.click()
  await expect(reef).toHaveValue("The light is gone.")
  await other.fill("The lens cracks.")
  await reef.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(0, 3)).toBe("The lens cracks.")
  expect(await stored(4, 3)).toBe("The light is gone.")
  await button(writer, "Read script").click()
  await button(page, "Edit scene").click()
  await expect(reef).toHaveValue("The light is gone.")
  await reef.press("Control+z")
  await expect(reef).toHaveValue(project.scenes[4].blocks[0].text)
  await other.press("Control+z")
  await expect(other).toHaveValue("The lens freezes.")
})

test("a saved reference keeps its undo history after a third scene takes its place", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  const swap = button(side(page), "Swap views")
  await swap.click()
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "Script text", "scrapes in the lock", "Footsteps Below")
  await other.fill("A key drops on the step.")
  await other.press("Control+s")
  await expect(writer.locator(".sw-head")).toContainText("Revision 4")
  await tab(page, "The Night Watch").click()
  await expect(other).toHaveValue("The lens freezes.")
  await other.press("Control+z")
  await expect(other).toHaveValue(project.scenes[0].blocks[0].text)
  await swap.click()
  await expect(main).toHaveValue(project.scenes[0].blocks[0].text)
  await main.press("Control+y")
  await expect(main).toHaveValue("The lens freezes.")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(3, 4)).toBe("A key drops on the step.")
  await button(writer, "Read script").click()
  await button(page, "Edit scene").click()
  await expect(main).toHaveValue("The lens freezes.")
  await main.press("Control+z")
  await expect(main).toHaveValue(project.scenes[0].blocks[0].text)
})

test("swap a text hit into the manuscript and save only the original draft", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await writeInPages(page)
  const writer = pagedWriter(page)
  const watch = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  const reef = writer.locator("#scene-write-" + project.scenes[4].blocks[1].id)
  await watch.fill("The lens freezes.")
  await watch.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(4, 8))
  await watch.press("Control+Backslash")
  await pickReference(page, "Script text", "a hundred yards offshore", "The Reef")
  const swap = button(side(page), "Swap views")
  await swap.click()
  await expect(reef).toBeFocused()
  await expect(refLine(page, 0)).toHaveValue("The lens freezes.")
  await swap.click()
  await expect(watch).toBeFocused()
  expect(await watch.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])).toEqual([4, 8])
  await swap.click()
  await expect(reef).toBeFocused()
  await reef.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await expect(writer.locator(".sw-head")).toContainText("Revision 3")
  const read = async (position: number) => (await invoke<{scene: Project["scenes"][number]}>(page, "scriptScene", {
    id: project.id, revision: 3, sceneId: project.scenes[position].id, position,
  })).scene
  expect(await read(4)).toEqual(project.scenes[4])
  expect((await read(0)).blocks[0].text).toBe("The lens freezes.")
})

test("paired drafts keep independent undo while hidden and publish one revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  await other.press("Control+z")
  await expect(other).toHaveValue(project.scenes[4].blocks[0].text)
  await expect(main).toHaveValue("The lens freezes.")
  await other.press("Control+y")
  await expect(other).toHaveValue("The light is gone.")
  await main.press("Control+z")
  await expect(main).toHaveValue(project.scenes[0].blocks[0].text)
  await expect(other).toHaveValue("The light is gone.")
  await main.press("Control+y")
  await revision(page, 2)
  await expect(side(page).getByRole("textbox")).toHaveCount(0)
  await expect(side(page)).toContainText("wrong side of the reef")
  await button(writer.locator(".sw-pair"), "References · The Reef").click()
  await expect(other).toHaveValue("The light is gone.")
  await other.press("Control+Backslash")
  await expect(side(page)).toHaveCount(0)
  await button(writer, "Read script").click()
  const leave = page.getByRole("dialog", { name: "Unsaved changes" })
  await expect(leave).toContainText("The Night Watch")
  await expect(leave).toContainText("The Reef")
  await button(leave, "Keep editing").click()
  expect(await stored(4, 2)).toBe(project.scenes[4].blocks[0].text)
  await main.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(0, 3)).toBe("The lens freezes.")
  expect(await stored(4, 3)).toBe("The light is gone.")
  await main.press("Control+Backslash")
  await expect(other).toHaveValue("The light is gone.")
  await other.press("Control+z")
  await expect(other).toHaveValue(project.scenes[4].blocks[0].text)
  await expect(main).toHaveValue("The lens freezes.")
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await expect(other).toBeFocused()
  expect(await stored(4, 4)).toBe(project.scenes[4].blocks[0].text)
  expect(await stored(0, 4)).toBe("The lens freezes.")
})

test("a single-scene save pauses reference history until the reconciled receipt arrives", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  const original = project.scenes[4].blocks[0].text
  const redo = button(writer, "Redo")
  await other.press("Control+z")
  await expect(other).toHaveValue(original)
  await expect(redo).toBeEnabled()
  const peer = project.scenes[3]
  await invoke(page, "saveParagraph", {
    id: project.id, revision: 2, position: 3, sceneId: peer.id, lineId: peer.blocks[0].id, text: "A key turns.",
  })
  let release!: () => void, committed!: () => void
  const gate = new Promise<void>((done) => (release = done))
  const pending = new Promise<void>((done) => (committed = done))
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "saveScriptScene") return route.continue()
    const response = await route.fetch()
    committed()
    expect(payload).not.toHaveProperty("companion")
    expect(await response.json()).toMatchObject({ revision: 4, reconciledFrom: 2 })
    await gate
    await route.fulfill({ response })
  })
  await other.press("Control+s")
  await pending
  try {
    const preview = side(page).locator(".rsheet-line p").first()
    await expect(preview).toHaveText(original)
    await expect(redo).toBeDisabled()
    // The toolbar still routes history shortcuts to the last focused pane.
    await button(writer, "Follow saved changes").press("Control+y")
    await expect(preview).toHaveText(original)
    await main.press("Control+z")
    await expect(main).toHaveValue(project.scenes[0].blocks[0].text)
    await main.press("Control+y")
    await expect(main).toHaveValue("The lens freezes.")
  } finally {
    release()
  }
  await expect(writer.locator(".sw-head")).toContainText("Revision 4")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await expect(other).toHaveValue(original)
  expect(await stored(0, 4)).toBe("The lens freezes.")
  expect(await stored(3, 4)).toBe("A key turns.")
  expect(await stored(4, 4)).toBe(original)
})

test("paired drafts recover a lost receipt while later typing stays in both panes", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { writer, main, other, stored } = await paired(page)
  let release!: () => void, committed!: () => void
  const gate = new Promise<void>((done) => (release = done))
  const pending = new Promise<void>((done) => (committed = done))
  let writes = 0,
    checks = 0
  await page.route("**/api/call", async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === "checkScriptSceneSave") checks++
    if (action !== "saveScriptScene" || ++writes > 1) return route.continue()
    const saved = await route.fetch()
    expect(saved.ok()).toBe(true)
    committed()
    await gate
    await route.abort()
  })
  await other.press("Control+s")
  await pending
  try {
    await expect(button(side(page), "Swap views")).toBeDisabled()
    await main.fill("The lens rotates again.")
    await other.fill("I can see the shore.")
  } finally {
    release()
  }
  await expect(writer.locator(".sw-head")).toContainText("Revision 3")
  await expect(writer.locator(".sw-state")).toHaveText("Unsaved changes")
  await expect(other).toBeFocused()
  await expect(other).toHaveValue("I can see the shore.")
  await expect(main).toHaveValue("The lens rotates again.")
  expect(writes).toBe(1)
  expect(checks).toBe(2)
  expect(await stored(0, 3)).toBe("The lens freezes.")
  expect(await stored(4, 3)).toBe("The light is gone.")
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(0, 4)).toBe("The lens rotates again.")
  expect(await stored(4, 4)).toBe("I can see the shore.")
})

test("paired drafts stage both conflicts and leave both untouched on cancel", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  for (const [position, revision, text] of [
    [0, 2, "A knock."],
    [4, 3, "Too late."],
  ] as const) {
    const scene = project.scenes[position]
    await invoke(page, "saveParagraph", {
      id: project.id,
      revision,
      position,
      sceneId: scene.id,
      lineId: scene.blocks[0].id,
      text,
    })
  }
  const compare = page.getByRole("dialog", { name: "Merge changes", exact: true })
  for (const cancel of [true, false]) {
    await button(writer, "Save").click()
    await expect(compare).toContainText("The Night Watch")
    await expect(compare).toContainText("A knock.")
    await button(compare, "Keep mine").click()
    await button(compare, "Keep editing").click()
    await expect(compare).toContainText("The Reef")
    await expect(compare).toContainText("Too late.")
    if (cancel) {
      await button(compare, "Cancel").click()
      await expect(main).toHaveValue("The lens freezes.")
      await expect(other).toHaveValue("The light is gone.")
      expect(await stored(0, 4)).toBe("A knock.")
      expect(await stored(4, 4)).toBe("Too late.")
    } else {
      await button(compare, messages.ui.mergePickLatest.en).click()
      await button(compare, "Keep editing").click()
    }
  }
  await expect(main).toHaveValue("The lens freezes.")
  await expect(other).toHaveValue("Too late.")
  await button(writer, "Save").click()
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(0, 5)).toBe("The lens freezes.")
  expect(await stored(4, 5)).toBe("Too late.")
})

test("paired writing resolves the owning scene of a text hit and keeps it through a cast edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await writeInPages(page)
  const writer = pagedWriter(page)
  const main = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  await main.press("Control+Backslash")
  await pickReference(page, "Script text", "wrong side of the reef", "The Reef")
  const hit = side(page).locator('.rsheet-line[data-highlight="true"] textarea')
  await hit.fill("We came in from the east.")
  await main.fill("The lens freezes.")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "Characters", "Eli", "Eli Ward")
  await button(side(page), "Open in main view").click()
  const cast = page.locator(".sk-catalog")
  await cast.getByLabel("Name", { exact: true }).fill("Elias Ward")
  await button(cast, "Save").click()
  await expect(heading(page)).toHaveText("Elias Ward")
  await button(writer.locator(".sw-pair"), "References · The Reef").click()
  await expect(refLine(page, 0)).toHaveValue("We came in from the east.")
  await expect(main).toHaveValue("The lens freezes.")
  await refLine(page, 0).press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await button(writer, "Read script").click()
  const saved = await invoke<{ scene: Project["scenes"][number]; speakers: Record<string, string> }>(
    page,
    "scriptScene",
    { id: project.id, sceneId: "reef", position: 4, revision: 4 },
  )
  expect(saved.scene.blocks[0].text).toBe("We came in from the east.")
  expect(saved.speakers.eli).toBe("Elias Ward")
  const original = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: project.id,
    sceneId: "watch",
    position: 0,
    revision: 4,
  })
  expect(original.scene.blocks[0].text).toBe("The lens freezes.")
})

test("paired receipt retry never repeats either save or overlooks a later peer edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { writer, main, other, project, stored } = await paired(page)
  let writes = 0
  const checks: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptScene" && ++writes === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort()
    }
    if (action === "checkScriptSceneSave") {
      expect(payload).not.toHaveProperty("blocks")
      checks.push(payload.sceneId)
      if (checks.length === 2) return route.abort()
    }
    return route.continue()
  })
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Unconfirmed")
  await expect(button(side(page), "Swap views")).toBeDisabled()
  await expect(button(writer, "Save")).toBeDisabled()
  await other.fill("I see two lights.")
  await invoke(page, "saveParagraph", {
    id: project.id,
    revision: 3,
    sceneId: "reef",
    position: 4,
    lineId: project.scenes[4].blocks[0].id,
    text: "The keeper has left.",
  })
  await button(writer, "Check save").click()
  await expect(writer.locator(".sw-state")).toHaveText("Unsaved changes")
  await expect(main).toHaveValue("The lens freezes.")
  await expect(other).toHaveValue("I see two lights.")
  expect(checks).toEqual(["watch", "reef", "watch", "reef"])
  expect(writes).toBe(1)
  await button(writer, "Save").click()
  const compare = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(compare).toContainText("I see two lights.")
  await expect(compare).toContainText("The keeper has left.")
  expect(await stored(4, 4)).toBe("The keeper has left.")
})

for (const mode of ["full", "paged"]) {
  test(mode + " reference paragraphs split and move across the page boundary without disturbing the manuscript", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const seed = example()
    const reef = seed.scenes[4]
    const before = reef.blocks.length
    while (reef.blocks.length < 36) {
      const i = reef.blocks.length
      reef.blocks.push({ id: "at" + i, text: "Weather report " + i, kind: "action", speaker: "" })
    }
    const project = await enter(page, seed)
    await alongside(page, "#5")
    if (mode === "paged") await writeInPages(page)
    const main = mode === "paged"
      ? pagedWriter(page).locator("#scene-write-" + project.scenes[0].blocks[0].id)
      : line(page, 0)
    await main.fill("No signal.")
    const tail = side(page).locator('[data-line-id="at31"] textarea')
    await tail.focus()
    await tail.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(7, 8))
    await tail.press("Enter")
    const added = refLine(page, 0)
    await expect(added).toHaveValue("report 31")
    await expect(added).toBeFocused()
    const newId = await side(page).locator(".rsheet-line").first().getAttribute("data-line-id")
    expect(newId).toBeTruthy()
    await added.press("Alt+ArrowUp")
    await expect(refLine(page, 31)).toHaveValue("report 31")
    await expect(refLine(page, 31)).toBeFocused()
    await refLine(page, 31).press("Control+z")
    await expect(added).toHaveValue("report 31")
    await expect(added).toBeFocused()
    await added.press("Control+z")
    await expect(tail).toHaveValue("Weather report 31")
    await expect(tail).toBeFocused()
    await tail.press("Control+Shift+z")
    await expect(added).toHaveValue("report 31")
    await expect(added).toBeFocused()
    await expect(main).toHaveValue("No signal.")
    await added.press("Control+s")
    if (mode === "paged") {
      await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
      const read = async (position: number) => (await invoke<{ scene: Project["scenes"][number] }>(
        page, "scriptScene", { id: project.id, sceneId: project.scenes[position].id, revision: 3, position },
      )).scene
      expect((await read(0)).blocks[0].text).toBe("No signal.")
      const stored = await read(4)
      expect(stored.blocks).toHaveLength(37)
      expect(stored.blocks[31]).toMatchObject({ id: "at31", text: "Weather" })
      expect(stored.blocks[32]).toMatchObject({ id: newId, text: "report 31" })
      expect(stored.blocks.slice(0, before)).toEqual(project.scenes[4].blocks.slice(0, before))
    }
    await button(side(page), "Swap views").click()
    await expect(mode === "full" ? page.locator("#b-" + newId) : page.locator("#scene-write-" + newId)).toHaveValue("report 31")
    await expect(refLine(page, 0)).toHaveValue("No signal.")
  })
}

async function referenceAction(p: Page, i: number, name: string) {
  await side(p).locator(".rsheet-line .rsheet-tools").nth(i).click()
  await p.getByRole("menuitem", { name, exact: true }).click()
}

for (const mode of ["full", "paged"]) {
  test(mode + " keeps direction, timing and translation history on the original half of a split cue", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const seed = example()
    const lines = seed.scenes[4].blocks
    const index = lines.length
    const timing = { durationMs: 1800 }
    lines.push({
      id: "return", text: "Wait.🌊Now!", kind: "dialogue", speaker: "mara", cueExtension: "(V.O.)",
      emphasis: [{ start: 0, end: 5, bold: true }, { start: 5, end: 11, italic: true }], timing,
      meta: {
        direction: "Whisper", status: "final", voice: "recorded",
        translations: { it: { text: "Aspetta.", status: "final" } },
      },
    })
    const project = await enter(page, seed)
    await alongside(page, "#5")
    if (mode === "paged") await writeInPages(page)
    const source = refLine(page, index)
    await source.focus()
    await source.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(5, 5))
    await source.press("Enter")
    const next = refLine(page, index + 1)
    await expect(next).toBeFocused()
    await expect(next).toHaveValue("🌊Now!")
    await expect(side(page).locator(".rsheet-cue").getByText("(V.O.)", { exact: true })).toHaveCount(2)
    const read = async (revision: number) => mode === "paged"
      ? (await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
          id: project.id, sceneId: project.scenes[4].id, revision, position: 4,
        })).scene
      : (await invoke(page, "get", { id: project.id })).scenes[4]
    const wait = async (revision: number, count: number) => {
      if (mode === "paged") await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
      await expect.poll(async () => (await read(revision)).blocks.length).toBe(count)
      return (await read(revision)).blocks
    }
    await next.press("Control+s")
    const saved = await wait(3, index + 2)
    expect(saved[index]).toMatchObject({
      id: "return", text: "Wait.", timing, cueExtension: "(V.O.)", emphasis: [{ start: 0, end: 5, bold: true }],
      meta: { direction: "Whisper", voice: "pickup", translations: { it: { text: "Aspetta.", status: "review" } } },
    })
    const tail = saved[index + 1]
    expect(tail).toMatchObject({
      text: "🌊Now!", kind: "dialogue", speaker: "mara", cueExtension: "(V.O.)",
      emphasis: [{ start: 0, end: 6, italic: true }],
    })
    expect(tail.id).not.toBe("return")
    expect(tail.timing).toBeUndefined()
    expect(tail.meta?.voice).toBeUndefined()
    expect(tail.meta?.translations).toBeUndefined()
    expect(tail.meta?.direction).toBeUndefined()

    await referenceAction(page, index, "Delete")
    await expect(source).toHaveValue("🌊Now!")
    await expect(refLine(page, index - 1)).toBeFocused()
    await page.keyboard.press("Control+s")
    if (mode === "paged") {
      const confirm = page.getByRole("dialog", { name: "Delete", exact: true })
      await expect(confirm).toContainText("Wait.")
      await button(confirm, "Keep editing").click()
      await expect(confirm).toHaveCount(0)
      expect((await read(3)).blocks).toEqual(saved)
      await source.press("Control+s")
      await button(confirm, "Save changes").click()
    }
    const cut = await wait(4, index + 1)
    expect(cut[index]).toEqual(tail)
    await source.press("Control+z")
    await expect(source).toHaveValue("Wait.")
    await source.press("Control+s")
    const restored = await wait(5, index + 2)
    expect(restored).toEqual(saved)
  })

  test(mode + " can start and rebuild an empty companion from the paragraph menu", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const seed = example()
    seed.scenes[4].blocks = []
    await enter(page, seed)
    await alongside(page, "#5")
    if (mode === "paged") await writeInPages(page)
    await button(side(page), "Add paragraph").click()
    const first = refLine(page, 0)
    await expect(first).toBeFocused()
    await first.fill("The door opens.")
    await referenceAction(page, 0, "Add paragraph")
    const second = refLine(page, 1)
    await expect(second).toBeFocused()
    await second.press("ArrowUp")
    await expect(first).toBeFocused()
    await first.press("ArrowDown")
    await expect(second).toBeFocused()
    await second.press("Backspace")
    await expect(first).toBeFocused()
    await referenceAction(page, 0, "Delete")
    await expect(button(side(page), "Add paragraph")).toBeVisible()
    await side(page).locator(".rsheet-heading textarea").press("Control+z")
    await expect(first).toHaveValue("The door opens.")
  })
}

for (const mode of ["full", "paged"]) {
  test(mode + " shows linked beats and knowledge before a cut and restores them on undo", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const seed = example()
    const scene = seed.scenes[1]
    const row = scene.blocks[1]
    const beat = seed.storylines![0].beats[1]
    beat.anchor = { kind: "line", id: row.id }
    const project = await enter(page, seed)
    await alongside(page, "#2")
    if (mode === "paged") await writeInPages(page)
    const first = refLine(page, 0)
    const linked = refLine(page, 1)
    await expect(linked).toHaveValue(row.text)
    const confirm = page.getByRole("dialog", { name: "Delete", exact: true })
    const check = async () => {
      await expect(confirm).toContainText(beat.title)
      await expect(confirm).toContainText("knowledge events")
      await expect(confirm).toContainText(row.text)
    }
    await referenceAction(page, 1, "Delete")
    if (mode === "paged") {
      await expect(first).toBeFocused()
      await first.press("Control+s")
    }
    await check()
    await confirm.press("Escape")
    await expect(confirm).toHaveCount(0)
    if (mode === "full") {
      await expect(linked).toHaveValue(row.text)
      await referenceAction(page, 1, "Delete")
      await check()
      await button(confirm, "Delete").click()
      await expect(first).toBeFocused()
      await first.press("Control+s")
    } else {
      await first.press("Control+s")
      await check()
      await button(confirm, "Save changes").click()
    }
    const impact = async (revision: number) => mode === "paged"
      ? invoke(page, "scriptCutImpact", { id: project.id, revision, blockIds: [row.id] })
      : invoke(page, "get", { id: project.id })
    if (mode === "paged") {
      await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
      expect(await impact(3)).toMatchObject({ beats: 0, knowledge: 0 })
    } else {
      await expect.poll(async () => (await impact(0)).storylines![0].beats[1].anchor).toBeUndefined()
      expect((await impact(0)).facts![0].events[0].blockId).toBeUndefined()
    }
    await first.press("Control+z")
    await expect(linked).toHaveValue(row.text)
    await linked.press("Control+s")
    if (mode === "paged") {
      await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
      expect(await impact(4)).toMatchObject({ beats: 1, titles: [beat.title], knowledge: 1 })
    } else {
      await expect.poll(async () => (await impact(0)).storylines).toEqual(project.storylines)
      expect((await impact(0)).facts).toEqual(project.facts)
    }
  })
}

for (const mode of ["full", "paged"]) {
  test(mode + " casts a new dialogue by alias outside the current scenes and preserves the cue through undo and swap", async ({ page, signIn }) => {
    await signIn(page, "editor")
    const seed = example()
    for (let i = 0; i < 1250; i++) {
      seed.characters.push({
        id: "guest" + i, name: "Porter " + i, description: "", color: "#9866cc",
        profile: { aliases: i === 1249 ? "Evening shift" : "Crew " + i },
      })
    }
    const project = await enter(page, seed)
    await alongside(page, "#5")
    if (mode === "paged") await writeInPages(page)
    await referenceAction(page, 0, "Add paragraph")
    const cue = refLine(page, 1)
    await expect(cue).toBeFocused()
    await cue.fill("The ship is here.")
    const row = side(page).locator(".rsheet-line").nth(1)
    await button(row, "Paragraph type · Action 2").click()
    await page.getByRole("menuitem", { name: "Dialogue", exact: true }).click()
    await expect(row).toHaveAttribute("data-kind", "dialogue")
    await expect(cue).toBeFocused()
    await cue.press("F2")
    const search = page.getByLabel("Find a speaker by name, alias or ID")
    await search.fill("Evening shift")
    await search.press("Enter")
    await expect(row.locator(".rsheet-actor")).toHaveText("Porter 1249")
    await expect(cue).toBeFocused()
    await cue.press("Control+z")
    await expect(row.locator(".rsheet-actor")).not.toHaveText("Porter 1249")
    await cue.press("Control+Shift+z")
    await expect(row.locator(".rsheet-actor")).toHaveText("Porter 1249")
    await referenceAction(page, 1, "Choose speaker F2")
    await expect(search).toBeFocused()
    await search.press("Escape")
    await expect(cue).toBeFocused()
    await cue.press("Control+1")
    await expect(row).toHaveAttribute("data-kind", "action")
    await cue.press("Control+z")
    await expect(row.locator(".rsheet-actor")).toHaveText("Porter 1249")
    const id = await row.getAttribute("data-line-id")
    await cue.press("Control+s")
    if (mode === "paged") {
      await expect(pagedWriter(page).locator(".sw-state")).toHaveText("Saved")
      const read = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
        id: project.id, sceneId: project.scenes[4].id, revision: 3, position: 4,
      })
      expect(read.scene.blocks[1]).toMatchObject({ id, speaker: "guest1249", text: "The ship is here." })
    } else {
      await expect.poll(async () => (await invoke(page, "get", { id: project.id })).scenes[4].blocks[1].speaker)
        .toBe("guest1249")
    }
    await button(side(page), "Swap views").click()
    await expect(page.locator(mode === "full" ? "#b-" + id : "#scene-write-" + id)).toHaveValue("The ship is here.")
    await expect(page.locator(".manuscript").getByText("Porter 1249", { exact: true }).first()).toBeVisible()
  })
}

test("the localized paragraph menu fits a narrow reference after dismissing the speaker picker", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  const scene = seed.scenes[4]
  scene.title = "The Reef — Narrow Channel / East Terminal / Groyne and Lighthouse at Dusk"
  const project = await invoke(page, "save", { project: seed })
  await invoke(page, "expandScript", { id: project.id, revision: 1 })
  await page.evaluate(() => localStorage.setItem("preferences", JSON.stringify({ language: "de", theme: "light" })))
  await page.reload()
  const labels = messages.ui
  await button(page, project.title).click()
  await button(page, labels.pgWrite.de).click()
  const main = page.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  await main.fill("Darkness.")
  await main.press("Control+Backslash")
  const search = page.getByRole("dialog", { name: labels.refChoose.de }).getByRole("searchbox")
  await search.fill("Narrow Channel")
  await expect(page.locator(".sw-ref-results button")).toHaveCount(1)
  await search.press("Enter")
  const row = page.locator(".rsheet-line").first()
  const line = row.locator("textarea")
  await line.fill("Das Licht ist erloschen.")
  await page.setViewportSize({ width: 390, height: 820 })
  await expect(page.locator(".sw-reference")).toHaveAttribute("data-stack", "true")
  await line.press("F2")
  const picker = page.locator(".speaker-popover input").first()
  await expect(picker).toBeFocused()
  await picker.press("Escape")
  await expect(line).toBeFocused()
  await row.locator(".rsheet-tools").press("Enter")
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: labels.delete.de, exact: true })).toBeVisible()
  await expect.poll(() => menu.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return Math.max(el.scrollWidth - el.clientWidth, -rect.left, rect.right - innerWidth, -rect.top, rect.bottom - innerHeight)
  })).toBeLessThanOrEqual(1)
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(line).toHaveValue("Das Licht ist erloschen.")
  await expect(main).toHaveValue("Darkness.")
})

async function branchWriter(page: Page) {
  const seed = example()
  const main = seed.scenes[0].choices[0]
  const second = seed.scenes[1].choices[0]
  main.translations = { it: { status: "final", text: "Rispondi" } }
  second.translations = { it: { status: "final", text: "Continua" } }
  const project = await enter(page, seed)
  await alongside(page, "#2")
  await writeInPages(page)
  const writer = pagedWriter(page)
  const primary = writer.locator(".sw-choices textarea").first()
  const other = side(page).locator(".rsheet-choice textarea").first()
  const get = async (position: number, revision: number) =>
    (await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
      id: project.id, revision, position, sceneId: project.scenes[position].id,
    })).scene
  return { writer, project, primary, other, get }
}

test("choice wording in both panes survives undo, swap, a lost reply and more typing", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { writer, project, primary, other, get } = await branchWriter(page)
  await expect(primary).toHaveValue("Answer the call")
  await expect(writer.locator(".sw-choices")).toContainText("A Familiar Voice")
  await primary.fill("🌊 Answer at once")
  await primary.press("Control+z")
  await expect(primary).toHaveValue("Answer the call")
  await expect(primary).toBeFocused()
  await primary.press("Control+Shift+z")
  await expect(primary).toHaveValue("🌊 Answer at once")
  await other.fill("Descend the stairs")
  const review = side(page).locator(".rsheet-choice .rsheet-progress")
  await expect(review).toHaveText(messages.ui.rtReview.en + " · 1")
  await other.press("Control+z")
  await expect(review).toHaveCount(0)
  await expect(other).toHaveValue(project.scenes[1].choices[0].label)
  await expect(primary).toHaveValue("🌊 Answer at once")
  await other.press("Control+Shift+z")
  await button(side(page), "Swap views").click()
  await expect(primary).toHaveValue("Descend the stairs")
  await expect(other).toHaveValue("🌊 Answer at once")
  await refLine(page, 0).fill("An incoming storm.")
  const writes: { choiceLabels?: object[]; companion?: { choiceLabels?: object[] } }[] = []
  let checks = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptScene") {
      writes.push(payload)
      if (writes.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort()
      }
    }
    if (action === "checkScriptSceneSave" && ++checks === 2) return route.abort()
    return route.continue()
  })
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Unconfirmed")
  await other.fill("Answer quietly")
  await button(writer, "Check save").click()
  await expect(writer.locator(".sw-state")).toHaveText("Unsaved changes")
  await expect(other).toHaveValue("Answer quietly")
  expect(writes).toHaveLength(1)
  expect(writes[0].choiceLabels).toEqual([{ id: project.scenes[1].choices[0].id, label: "Descend the stairs" }])
  expect(writes[0].companion?.choiceLabels).toEqual([{ id: project.scenes[0].choices[0].id, label: "🌊 Answer at once" }])
  const first = await get(0, 3)
  const second = await get(1, 3)
  expect(first.blocks[0].text).toBe("An incoming storm.")
  for (const [position, scene, label] of [[0, first, "🌊 Answer at once"], [1, second, "Descend the stairs"]] as const) {
    const saved = project.scenes[position].choices[0]
    expect(scene.choices[0]).toEqual({
      ...saved, label, translations: { it: { ...saved.translations!.it, status: "review" } },
    })
  }
  expect(first.choices[1]).toEqual(project.scenes[0].choices[1])
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect((await get(0, 4)).choices[0].label).toBe("Answer quietly")
  expect(writes).toHaveLength(2)
  await revision(page, 3)
  await expect(side(page).locator(".rsheet-choice").first()).toContainText("🌊 Answer at once")
  await expect(side(page).locator(".rsheet-choice textarea")).toHaveCount(0)
})

test("paired choice conflicts compare by ID after a peer reorder and apply both decisions together", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { project, writer, primary, other, get } = await branchWriter(page)
  await primary.fill("My answer")
  await other.fill("My next line")
  for (const [position, label] of [[0, "Their answer"], [1, "Their next line"]] as const) {
    const scene = project.scenes[position]
    const { id, translations, ...fields } = scene.choices[0]
    await invoke(page, "saveScriptChoice", {
      id: project.id, revision: 2 + position, position, sceneId: scene.id,
      change: { kind: "update", id, fields: { ...fields, label }, index: position === 0 ? 1 : 0 },
    })
  }
  const compare = page.getByRole("dialog", { name: "Merge changes", exact: true })
  for (const cancel of [true, false]) {
    await other.press("Control+s")
    await expect(compare).toContainText(messages.ui.choiceLabel.en + " 2")
    await expect(compare).toContainText("Their answer")
    await expect(compare).toContainText("My answer")
    await button(compare, "Keep mine").click()
    await button(compare, "Keep editing").click()
    await expect(compare).toContainText("Their next line")
    if (cancel) {
      await button(compare, "Cancel").click()
      await expect(primary).toHaveValue("My answer")
      await expect(other).toHaveValue("My next line")
      expect((await get(0, 4)).choices[1].label).toBe("Their answer")
    } else {
      await button(compare, messages.ui.mergePickLatest.en).click()
      await button(compare, "Keep editing").click()
    }
  }
  await expect(primary).toHaveValue("Check the logbook")
  await expect(writer.locator(".sw-choices textarea").nth(1)).toHaveValue("My answer")
  await expect(other).toHaveValue("Their next line")
  await button(writer, "Save").click()
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  const result = await get(0, 5)
  expect(result.choices[1].id).toBe(project.scenes[0].choices[0].id)
  expect(result.choices[1].label).toBe("My answer")
  expect(result.choices[1].logic).toEqual(project.scenes[0].choices[0].logic)
  expect((await get(1, 5)).choices[0].label).toBe("Their next line")
})

test("a full editor choice edit can be undone after growth and redone in the same project", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  const original = seed.scenes[0].choices[0]
  original.translations = { it: { status: "final", text: "Rispondi" } }
  const project = await enter(page, seed)
  await alongside(page, "#1")
  const field = side(page).locator(".rsheet-choice textarea").first()
  await field.fill("A new reply")
  await field.press("Control+s")
  await expect.poll(async () => (await invoke(page, "get", { id: project.id })).scenes[0].choices[0].label).toBe("A new reply")
  await writeInPages(page)
  const writer = pagedWriter(page)
  const choice = writer.locator(".sw-choices textarea").first()
  await expect(choice).toHaveValue("A new reply")
  await choice.press("Control+z")
  await expect(choice).toHaveValue(original.label)
  await expect(field).toHaveValue(original.label)
  await choice.press("Control+Shift+z")
  await expect(field).toHaveValue("A new reply")
  await field.fill("The final reply")
  await expect(choice).toHaveValue("The final reply")
  await field.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  const { scene } = await invoke<{ scene: Project["scenes"][number] }>(page, "scriptScene", {
    id: project.id, revision: 4, position: 0, sceneId: seed.scenes[0].id,
  })
  expect(scene.choices[0].label).toBe("The final reply")
  expect(scene.choices[0].translations?.it.status).toBe("review")
  expect(scene.choices[0].target).toBe(original.target)
})

test("choice targets follow only the current page and a hidden companion survives a destination jump", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  const scene = seed.scenes[0]
  for (let i = 2; i < 33; i++) scene.choices.push({
    id: "route" + i, label: "Route " + i, target: seed.scenes[i === 32 ? 4 : 1].id, condition: "", effect: "",
  })
  const { id } = await enter(page, seed)
  await alongside(page, "#2")
  let release!: () => void
  const pause = new Promise<void>((done) => { release = done })
  const offsets: number[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "scriptChoiceContext" || payload.targetOffset === undefined) return route.continue()
    offsets.push(payload.targetOffset)
    if (payload.targetOffset === 16) {
      const response = await route.fetch()
      await pause
      await route.fulfill({ response }).catch(() => {})
    } else await route.continue()
  })
  await writeInPages(page)
  const writer = pagedWriter(page)
  const rows = writer.locator(".sw-choices")
  const other = side(page).locator(".rsheet-choice textarea").first()
  await expect(rows.locator("textarea")).toHaveCount(16)
  await expect(rows).toContainText("A Familiar Voice")
  await other.fill("Return to the deck")
  await rows.getByRole("button", { name: /17–32/ }).click()
  await expect.poll(() => offsets).toContain(16)
  await rows.getByRole("button", { name: /33–33/ }).click()
  await expect(rows.locator("textarea")).toHaveCount(1)
  await expect(rows).toContainText("The Reef")
  release()
  await rows.locator("textarea").fill("Cross the reef")
  await rows.getByRole("button", { name: /The Reef/ }).click()
  await expect(heading(page)).toHaveText("The Reef")
  await writer.locator(".sw-pair button").click()
  await expect(other).toHaveValue("Return to the deck")
  await expect(rows).toContainText("The Reef")
  expect(offsets).toEqual([0, 16, 32])
  await other.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  const read = async (position: number) => (await invoke<{ scene: Project["scenes"][number] }>(page,
    "scriptScene", { id, revision: 3, position, sceneId: seed.scenes[position].id })).scene
  expect((await read(0)).choices[32].label).toBe("Cross the reef")
  expect((await read(1)).choices[0].label).toBe("Return to the deck")
})

for (const mode of ["full", "paged"] as const) {
  test(mode + " keeps the focused choice and selection visible when the writing panes stack", async ({ page, signIn }) => {
    await signIn(page, "editor")
    await enter(page, example())
    await alongside(page, "#5")
    if (mode === "paged") await writeInPages(page)
    const field = side(page).locator(".rsheet-choice textarea").first()
    await field.fill("Follow the shore until the last buoy.")
    await field.evaluate((input: HTMLTextAreaElement) => {
      input.scrollIntoView({ block: "center" })
      input.setSelectionRange(11, 16, "backward")
    })
    await expect(field).toBeInViewport({ ratio: 0.9 })
    const selection = () => field.evaluate((input: HTMLTextAreaElement) =>
      [input.selectionStart, input.selectionEnd, input.selectionDirection])
    const original = await selection()
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 820 })
      await expect.poll(() => side(page).evaluate((panel) => panel.getBoundingClientRect().top > 250))
        .toBe(width === 390)
      await expect(field).toBeFocused()
      await expect(field).toBeInViewport({ ratio: 0.9 })
      expect(await selection()).toEqual(original)
    }
    await field.press("Control+z")
    await expect(field).not.toHaveValue("Follow the shore until the last buoy.")
  })
}

test("restoring a swapped scene never redirects typing from the other pane", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { writer, main, other, stored, project } = await paired(page)
  const swap = button(side(page), "Swap views")
  await swap.click()
  await expect(other).toHaveValue("The lens freezes.")
  // Move focus into the reference after the layout pass, before a queued
  // animation frame can attempt to restore the previous text selection.
  await page.evaluate((id) => {
    function enterReference(event: FocusEvent) {
      if (!(event.target instanceof HTMLTextAreaElement) || event.target.id !== id) return
      document.removeEventListener("focusin", enterReference)
      queueMicrotask(() => {
        const field = document.querySelector<HTMLTextAreaElement>(".reference-pane .rsheet-line textarea")
        field?.focus()
        field?.select()
      })
    }
    document.addEventListener("focusin", enterReference)
  }, "scene-write-" + project.scenes[0].blocks[0].id)
  await swap.click()
  await expect(main).toHaveValue("The lens freezes.")
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await expect(other).toBeFocused()
  await page.keyboard.insertText("The beacon flickers.")
  await expect(other).toHaveValue("The beacon flickers.")
  await main.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(await stored(0, 3)).toBe("The lens freezes.")
  expect(await stored(4, 3)).toBe("The beacon flickers.")
})

test("a tall choice keeps the moving end of a selection in view across repeated pane changes", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  await enter(page, example())
  await alongside(page, "#5")
  await writeInPages(page)
  const field = side(page).locator(".rsheet-choice textarea").first()
  // Fixed short rows let us check the visible line without using the
  // editor's caret measurement or depending on any specific font metrics.
  const text = Array.from({ length: 85 }, (_, i) => "Take " + String(i).padStart(2, "0")).join("\n")
  await field.fill(text)
  for (const direction of ["backward", "forward"] as const) {
    await field.evaluate((input: HTMLTextAreaElement, dir) => input.setSelectionRange(122, 562, dir), direction)
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 820 })
      await expect.poll(() => side(page).evaluate((panel) => panel.getBoundingClientRect().top > 250))
        .toBe(width === 390)
      await expect(field).toBeFocused()
      await expect.poll(() => field.evaluate((input: HTMLTextAreaElement) => {
        const pane = input.closest(".reference-scroll")!.getBoundingClientRect()
        const style = getComputedStyle(input)
        const height = parseFloat(style.lineHeight)
        const offset = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd
        const row = input.value.slice(0, offset).split("\n").length - 1
        const top = input.getBoundingClientRect().top + parseFloat(style.borderTopWidth)
          + parseFloat(style.paddingTop) + row * height - input.scrollTop
        return [input.selectionStart, input.selectionEnd, input.selectionDirection,
          top >= pane.top && top + height <= pane.bottom]
      })).toEqual([122, 562, direction, true])
    }
  }
})

test("paged alternates in the second scene apply a recorded line and a choice in one revision", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  const scene = seed.scenes[4]
  const line = scene.blocks[0]
  line.meta = { voice: "recorded", translations: { it: { status: "final", text: "Lei chiama." } } }
  scene.choices[0].translations = { fr: { status: "final", text: "Rester." } }
  const { id } = await enter(page, seed)
  await alongside(page, "#5")
  await writeInPages(page)
  const writer = pagedWriter(page)
  const original = refLine(page, 0)
  await original.focus()
  await side(page).locator(".rsheet-line .rsheet-tools").first().click()
  await page.getByRole("menuitem", { name: "Line alternates", exact: true }).click()
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  const choose = async (text: string) => {
    await button(shelf, "New alternate").click()
    await shelf.getByRole("textbox", { name: "Alternate wording" }).fill(text)
    await button(shelf, "Save alternate").click()
    await button(shelf.locator(".alt-options article").filter({ hasText: text }), "Choose for review").click()
  }
  await expect(shelf.locator(".alt-line[aria-pressed=true]")).toContainText(line.text)
  await choose("The beam is pointing inland.")
  await button(shelf, "Add a line").click()
  const picker = page.getByRole("dialog", { name: "Add a line" })
  await picker.getByRole("textbox").fill(scene.choices[0].id)
  await picker.locator(".alt-line").filter({ hasText: scene.choices[0].label }).click()
  await choose("Send a flare.")
  await button(shelf, "Review changes · 2").click()
  await expect(shelf.locator(".alt-review article").first()).toContainText("Recorded → Pickup")
  await expect(shelf.locator(".alt-review article").last()).toContainText("fr → In review")
  await button(shelf, "Apply to script · 2").click()
  await expect(shelf).toHaveCount(0)
  await expect(original).toHaveValue("The beam is pointing inland.")
  const label = side(page).locator(".rsheet-choice textarea").first()
  await expect(label).toHaveValue("Send a flare.")
  const read = async (revision: number) => (await invoke<{ scene: Project["scenes"][number] }>(
    page, "scriptScene", { id, sceneId: scene.id, position: 4, revision },
  )).scene
  const saved = await read(3)
  expect(saved.blocks[0].meta?.voice).toBe("pickup")
  expect(saved.choices[0].translations?.fr.status).toBe("review")
  await label.press("Control+z")
  await expect(label).toHaveValue(scene.choices[0].label)
  await expect(original).toHaveValue(line.text)
  await label.press("Control+y")
  await expect(label).toHaveValue("Send a flare.")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await original.press("Control+Shift+L")
  await expect(shelf.locator(".alt-options article").filter({ hasText: line.text })).toBeVisible()
  await button(shelf, "Close").click()
  await button(writer, "Read script").click()
  await button(page, "Edit scene").click()
  await expect(original).toHaveValue("The beam is pointing inland.")
})

test("paged line history saves both drafts only on confirmation and restores either pane in place", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await alongside(page, "#5")
  await writeInPages(page)
  const writer = pagedWriter(page)
  const main = writer.locator("#scene-write-" + project.scenes[0].blocks[2].id)
  const other = side(page).locator(".rsheet-choice textarea").first()
  const original = project.scenes[4].choices[0].label
  const prompt = page.getByRole("dialog", { name: "Unsaved changes" })
  const history = page.getByRole("dialog", { name: "Line history", exact: true })
  const calls: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) calls.push(r.postDataJSON().action)
  })
  const openHistory = async () => {
    await side(page).locator(".rsheet-choice .rsheet-tools").first().click()
    await page.getByRole("menuitem", { name: "Line history", exact: true }).click()
  }
  await main.fill("Is anybody listening?")
  await other.fill("Return while the tide is low.")
  await openHistory()
  await expect(prompt).toContainText(project.scenes[0].title)
  await expect(prompt).toContainText(project.scenes[4].title)
  await button(prompt, "Keep editing").click()
  await expect(main).toHaveValue("Is anybody listening?")
  await expect(other).toHaveValue("Return while the tide is low.")
  expect(calls).not.toContain("saveScriptScene")
  await openHistory()
  await button(prompt, "Save changes").click()
  await expect(history.locator(".rev-texts")).toContainText(original)
  await button(history, "Restore wording").click()
  await expect(history).toHaveCount(0)
  await expect(other).toHaveValue(original)
  await expect(main).toHaveValue("Is anybody listening?")
  await main.focus()
  const options = writer.locator(".paragraph[data-selected=true] .sw-line-actions")
  await page.setViewportSize({ width: 390, height: 820 })
  await expect.poll(() => options.evaluate((node) => {
    const pane = node.closest(".page-scroll")!
    const rect = node.getBoundingClientRect()
    return pane.scrollWidth === pane.clientWidth && rect.right <= pane.getBoundingClientRect().right
  })).toBe(true)
  await page.setViewportSize({ width: 1480, height: 940 })
  await options.click()
  await page.getByRole("menuitem", { name: "Line history", exact: true }).click()
  await expect(history.locator(".rev-texts")).toContainText(project.scenes[0].blocks[2].text)
  await button(history, "Restore wording").click()
  await expect(main).toHaveValue(project.scenes[0].blocks[2].text)
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await other.press("Control+z")
  await expect(other).toHaveValue("Return while the tide is low.")
  await main.press("Control+z")
  await expect(main).toHaveValue("Is anybody listening?")
  await main.press("Control+y")
  await other.press("Control+y")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  expect(calls.filter((a) => a === "saveScriptScene")).toHaveLength(1)
  expect(calls.filter((a) => a === "restoreScriptText")).toHaveLength(2)
  expect(calls).not.toContain("get")
  expect(calls).not.toContain("openProject")
  await button(writer, "Read script").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 5")
})

test("paged alternates keep existing proposals in their own scene and jump to a later page of choices", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const seed = example()
  const primary = seed.scenes[0]
  for (let i = 2; i < 33; i++) primary.choices.push({
    id: "route" + i, label: "Route " + i, target: seed.scenes[1].id, condition: "", effect: "",
  })
  const { id } = await enter(page, seed)
  const phrase = "A quiet signal."
  for (const [lineId, text] of [
    [primary.blocks[0].id, phrase],
    [primary.choices[32].id, "Deliver the message."],
    [seed.scenes[4].blocks[0].id, "In the other scene."],
  ]) await invoke(page, "alternateSave", { id, revision: 1, lineId, text, note: "", shared: false })
  await writeInPages(page)
  const writer = pagedWriter(page)
  const first = writer.locator("#scene-write-" + primary.blocks[0].id)
  await expect(writer.locator(".sw-index").first()).toHaveAttribute("data-alt-count", "1")
  await first.press("Control+Shift+L")
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  await expect(shelf.locator(".alt-options article")).toContainText(phrase)
  await expect(shelf.locator(".alt-line")).toHaveCount(2)
  const batches: string[][] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const { action, payload } = request.postDataJSON()
    if (action === "alternatePage" && !payload.lineId) batches.push(payload.lineIds)
  })
  await button(shelf, "Writer’s comparison sheet").click()
  const file = page.waitForEvent("download")
  await button(page.getByRole("dialog", { name: "Writer’s comparison sheet" }), "Export").click()
  const report = await readFile(await (await file).path(), "utf8")
  expect(report).toContain(phrase)
  expect(report).toContain("Deliver the message.")
  expect(report).not.toContain("In the other scene.")
  expect(batches).toEqual([[primary.blocks[0].id, primary.choices[32].id]])
  await shelf.locator(".alt-line").filter({ hasText: "Route 32" }).click()
  await button(shelf, "Open in script").click()
  const label = writer.locator("#scene-choice-route32")
  await expect(label).toBeFocused()
  await writer.locator(".sw-choice .sw-line-actions").click()
  await page.getByRole("menuitem", { name: "Line alternates", exact: true }).click()
  await expect(shelf.locator(".alt-options article")).toContainText("Deliver the message.")
  await button(shelf, "Choose for review").click()
  await button(shelf, "Review changes · 1").click()
  await button(shelf, "Apply to script · 1").click()
  await expect(label).toHaveValue("Deliver the message.")
  await expect(first).toHaveValue(primary.blocks[0].text)
  await expect(writer.locator(".sw-choice-number")).toHaveAttribute("data-alt-count", "2")
  await label.press("Control+z")
  await expect(label).toHaveValue("Route 32")
  await label.press("Control+y")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await button(writer, "Read script").click()
  const compact = "Switch to full editor"
  await button(page, compact).click()
  await button(page.getByRole("dialog", { name: compact }), compact).click()
  await line(page, 0).press("Control+Shift+L")
  await expect(shelf.locator(".alt-line")).toHaveCount(3)
  await shelf.locator(".alt-line").filter({ hasText: "Deliver the message." }).click()
  await expect(shelf.locator(".alt-options article").filter({ hasText: "Route 32" })).toHaveCount(1)
  await button(shelf, "Close").click()
  const restored = await invoke(page, "get", { id })
  expect(restored.id).toBe(id)
  expect(restored.scenes[0].choices[32].label).toBe("Deliver the message.")
  expect(restored.revision).toBe(4)
})

test("project alternates compare and adopt distant lines in one paged revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  const first = seed.scenes[0]
  const last = seed.scenes[4]
  const source = "Fog gathers. ".repeat(24) + "Wayfinder lights the stairs."
  first.blocks[0].text = source
  const { id } = await enter(page, seed)
  for (const [lineId, text] of [
    [last.blocks[0].id, "A new ending."],
    [first.blocks[0].id, "A new beginning."],
  ]) await invoke(page, "alternateSave", { id, revision: 1, lineId, text, note: "", shared: false })
  await writeInPages(page)
  await button(pagedWriter(page), "Read script").click()
  const calls: { action: string; payload: Record<string, unknown> }[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call")) calls.push(request.postDataJSON())
  })
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  await button(page, "Line alternates").click()
  await expect(shelf.locator(".alt-line")).toHaveCount(2)
  await expect(shelf.locator(".alt-line").first()).toContainText(first.title)
  await expect(shelf.locator(".alt-options article")).toContainText("A new beginning.")
  const query = shelf.getByRole("textbox", { name: "Search lines, scenes, speakers or alternates" })
  await query.fill("wayfinder")
  await expect(shelf.locator(".alt-line")).toHaveCount(1)
  await expect(shelf.locator(".alt-line")).toContainText(first.title)
  await button(shelf, "Writer’s comparison sheet").click()
  const file = page.waitForEvent("download")
  await button(page.getByRole("dialog", { name: "Writer’s comparison sheet" }), "Export").click()
  const report = await readFile(await (await file).path(), "utf8")
  expect(report).toContain(source)
  expect(report).not.toContain("A new ending.")
  await button(shelf, "Choose for review").click()
  await query.fill("new ending")
  await shelf.locator(".alt-line").filter({ hasText: last.title }).click()
  await expect(shelf.locator(".alt-options article")).toContainText("A new ending.")
  await button(shelf, "Choose for review").click()
  await button(shelf, "Review changes · 2").click()
  const rows = shelf.locator(".alt-review article")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("Wayfinder")
  await expect(rows.last()).toContainText(last.title)
  await button(shelf, "Apply to script · 2").click()
  await expect(shelf).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  expect(calls.filter((c) => c.action === "alternateApply").map((c) => c.payload)).toEqual([
    expect.objectContaining({ id, revision: 2, paged: true, picks: [expect.anything(), expect.anything()] }),
  ])
  expect(calls.some((c) => c.action === "get")).toBe(false)
  for (const [position, scene, text] of [[0, first, "A new beginning."], [4, last, "A new ending."]] as const) {
    const saved = await invoke<{ scene: typeof first }>(page, "scriptScene", {
      id, revision: 3, sceneId: scene.id, position,
    })
    expect(saved.scene.blocks[0].text).toBe(text)
  }
  await button(page.locator(".pg-wording"), "Undo").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 4")
  for (const [position, scene] of [[0, first], [4, last]] as const) {
    const saved = await invoke<{ scene: typeof first }>(page, "scriptScene", {
      id, revision: 4, sceneId: scene.id, position,
    })
    expect(saved.scene.blocks[0].text).toBe(scene.blocks[0].text)
  }
  await button(page.locator(".pg-wording"), "Redo").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 5")
  await button(page, "Line alternates").click()
  await expect(shelf.locator(".alt-options article")).toHaveCount(2)
  await expect(shelf.locator(".alt-options")).toContainText("Wayfinder")
  await shelf.locator(".alt-line").filter({ hasText: last.title }).click()
  await button(shelf, "Open in script").click()
  await expect(page.locator(".script-browser")).toContainText("A new ending.")
})

test("project alternates can start from an empty library and find a choice or paragraph", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const seed = example()
  const first = seed.scenes[0]
  const last = seed.scenes[4]
  last.blocks[0].text = "A distant light appears."
  await enter(page, seed)
  await writeInPages(page)
  await button(pagedWriter(page), "Read script").click()
  await button(page, "Line alternates").click()
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  const picker = page.getByRole("dialog", { name: "Add a line", exact: true })
  await button(shelf, "Add a line").click()
  await picker.locator(".alt-line").filter({ hasText: first.title }).click()
  await picker.locator(".alt-line").filter({ hasText: first.choices[0].label }).click()
  await button(shelf, "New alternate").click()
  const draft = shelf.getByRole("textbox", { name: "Alternate wording" })
  await draft.fill("Stay here.")
  await button(shelf, "Save alternate").click()
  await expect(shelf.locator(".alt-options")).toContainText("Stay here.")
  await button(shelf, "Add a line").click()
  await button(picker, "Script text").click()
  await picker.getByRole("textbox").fill("distant light")
  await picker.locator(".alt-line").filter({ hasText: "A distant light" }).click()
  await button(shelf, "New alternate").click()
  await expect(draft).toHaveValue(last.blocks[0].text)
  await draft.fill("Lanterns in the fog.")
  await page.keyboard.press("Escape")
  await button(page, "Keep writing").click()
  await expect(draft).toHaveValue("Lanterns in the fog.")
  await button(shelf, "Save alternate").click()
  await expect(shelf.locator(".alt-options")).toContainText("Lanterns in the fog.")
  await expect(shelf.locator(".alt-line")).toHaveCount(2)
  await button(shelf, "Close").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
})

test("project alternates recover deleted proposals privately and refuse undo over a concurrent save", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await invoke(page, "save", { project: example() })
  const { id } = project
  const removed = project.scenes[0].blocks.shift()!
  const target = project.scenes[4]
  const lineId = target.blocks[0].id
  const text = "Keep the lantern burning."
  await invoke(page, "alternateSave", { id, revision: 1, lineId: removed.id, text, note: "From the first draft", shared: true })
  await invoke(page, "expandScript", { id, revision: 1, project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Line alternates").click()
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  const picker = page.getByRole("dialog", { name: "Add a line", exact: true })
  await expect(shelf.locator(".alt-line")).toContainText("This line is no longer in the draft.")
  await expect(shelf.locator(".alt-options")).toContainText(text)
  await expect(shelf.locator(".alt-preview")).toContainText("This line is no longer in the draft.")
  await button(shelf, "More actions").click()
  await page.getByRole("menuitem", { name: "Copy to another line" }).click()
  await picker.locator(".alt-line").filter({ hasText: target.title }).click()
  await picker.locator(".alt-line").first().click()
  await expect(shelf.getByRole("textbox", { name: "Alternate wording" })).toHaveValue(text)
  await expect(shelf.getByRole("textbox", { name: "Writer’s note" })).toHaveValue("From the first draft")
  await button(shelf, "Save alternate").click()
  await expect(shelf.locator(".alt-line")).toHaveCount(2)
  const list = await invoke<{ items: { lineId: string; shared: boolean }[] }>(page, "alternatePage", { id })
  expect(list.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ lineId: removed.id, shared: true }),
    expect.objectContaining({ lineId, shared: false }),
  ]))
  await button(shelf, "Choose for review").click()
  await button(shelf, "Review changes · 1").click()
  await button(shelf, "Apply to script · 1").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  const next = await invoke<{ altId: string; version: number }>(page, "alternateSave", {
    id, revision: 3, lineId, text: "The next writer's change.", shared: false, note: "",
  })
  await invoke(page, "alternateApply", {
    id, revision: 3, paged: true, picks: [{ altId: next.altId, version: next.version }],
  })
  await button(page.locator(".pg-wording"), "Undo").click()
  await expect(page.getByRole("alert")).toContainText("The script changed")
  await button(page, "Load latest").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 4")
  await expect(page.locator(".pg-wording")).toHaveCount(0)
  const saved = await invoke<{ scene: typeof target }>(page, "scriptScene", {
    id, revision: 4, position: 4, sceneId: target.id,
  })
  expect(saved.scene.blocks[0].text).toBe("The next writer's change.")
})

test("project alternates recover a lost multi-scene acknowledgement without creating a second revision", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const project = await invoke(page, "save", { project: example() })
  const { id } = project
  const lines = [project.scenes[0].blocks[0], project.scenes[4].blocks[0]]
  for (const [i, line] of lines.entries()) {
    await invoke(page, "alternateSave", {
      id, revision: 1, lineId: line.id, text: "After the storm " + i, shared: false, note: "",
    })
  }
  await invoke(page, "expandScript", { id, revision: 1 })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await button(page, "Line alternates").click()
  const shelf = page.getByRole("dialog", { name: "Line alternates", exact: true })
  await button(shelf, "Choose for review").click()
  await shelf.locator(".alt-line").last().click()
  await button(shelf, "Choose for review").click()
  await button(shelf, "Review changes · 2").click()
  const attempts: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "alternateApply") {
      attempts.push(payload.requestId)
      if (attempts.length === 1) {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        expect((await response.json()).revision).toBe(3)
        return route.abort()
      }
    }
    await route.continue()
  })
  await button(shelf, "Apply to script · 2").click()
  await expect(page.locator(".pg-wording")).toContainText("Revision 3")
  expect(attempts[0]).toBeTruthy()
  expect(attempts).toEqual([attempts[0], attempts[0]])
  await page.reload()
  await button(page, project.title).click()
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  const list = await invoke<{ items: { text: string }[] }>(page, "alternatePage", { id })
  expect(list.items).toHaveLength(4)
  for (const line of lines) expect(list.items.some((a) => a.text === line.text)).toBe(true)
})

test("search from the companion saves both scenes once and scopes to the focused choice", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await alongside(page, "#5")
  await writeInPages(page)
  const main = pagedWriter(page).locator("#scene-write-" + project.scenes[0].blocks[2].id)
  const other = side(page).locator(".rsheet-choice textarea").first()
  const prompt = page.getByRole("dialog", { name: "Unsaved changes" })
  const modal = page.locator(".fs-dialog")
  const writes: string[] = []
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/call")) return
    const { action, payload } = request.postDataJSON()
    if (action === "saveScriptScene") writes.push(payload.companion?.sceneId)
  })
  await main.fill("Take the copper lantern.")
  await other.fill("Leave the copper lantern by the shore.")
  await other.press("Control+k")
  await expect(prompt).toContainText(project.scenes[0].title)
  await expect(prompt).toContainText(project.scenes[4].title)
  await button(prompt, "Keep editing").click()
  expect(writes).toEqual([])
  await expect(main).toHaveValue("Take the copper lantern.")
  await expect(other).toHaveValue("Leave the copper lantern by the shore.")
  await other.press("Control+k")
  await button(prompt, "Save changes").click()
  await modal.getByLabel("Search script").fill("copper lantern")
  await expect(modal.locator(".fs-hit")).toHaveCount(2)
  await button(modal, "Search in · Script").click()
  await page.getByRole("menuitem", { name: /Current scene/ }).click()
  await expect(modal.locator(".fs-hit")).toHaveCount(1)
  await expect(modal.locator(".fs-hit")).toContainText("by the shore.")
  await button(modal, "Open result").click()
  await expect(page.locator('[data-selected-choice="true"]')).toContainText("Leave the copper lantern by the shore.")
  expect(writes).toEqual([project.scenes[4].id])
})

test("paged references reopen the exact fact, location or entry and return to the same selection", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const project = await enter(page, example())
  await writeInPages(page)
  const writer = pagedWriter(page)
  const first = writer.locator("#scene-write-" + project.scenes[0].blocks[0].id)
  const draft = "A beam crosses the channel."
  await first.fill(draft)
  await first.press("Control+Backslash")
  await pickReference(page, "World", "every year", "The call comes every year")
  const open = button(side(page), "Open in main view")
  await expect(open).toBeDisabled()
  await first.press("Control+s")
  await expect(writer.locator(".sw-state")).toHaveText("Saved")
  await first.focus()
  await first.press("Home")
  await first.press("Shift+ArrowRight")
  await first.press("Shift+ArrowRight")
  await expect(open).toBeEnabled()
  await open.click()
  const modal = page.locator(".script-world")
  await expect(modal.locator(".kn-detail h2")).toHaveText("The call comes every year")
  await button(modal, "Edit fact").click()
  const editor = page.getByRole("dialog").last()
  await editor.getByRole("textbox", { name: "Notes" }).fill("Check the anniversary.")
  await button(editor, "Save").click()
  const back = button(modal, "Back · References")
  await back.click()
  await button(editor, "Save").click()
  await expect(heading(page)).toHaveText("The call comes every year")
  await expect(side(page)).toContainText("Check the anniversary.")
  await expect(first).toHaveValue(draft)
  await expect(first).toBeFocused()
  await expect.poll(() => first.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 2])
  await button(side(page), "Add a reference").click()
  await pickReference(page, "World", "North Point", "North Point")
  await open.click()
  await expect(modal.locator(".at-heading")).toContainText("North Point")
  await back.click()
  await expect(heading(page)).toHaveText("North Point")
  await button(side(page), "Add a reference").click()
  await pickReference(page, "World", "bus-fare", "Bus fare")
  await open.click()
  await expect(modal.locator(".world-panel h2")).toHaveText("Bus fare")
  await back.click()
  await expect(heading(page)).toHaveText("Bus fare")
  await expect(first).toHaveValue(draft)
})

test("paged event references open the selected timeline record and restore the writing selection", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const input = example()
  input.events = ["First tide", "Second tide"].map((title, i) => ({
    id: "tide" + i, title, description: "", color: "#447799", status: "draft",
    start: 60 * i, duration: 30, branch: "", characterIds: [], storylineIds: [], after: [],
  }))
  const project = await enter(page, input)
  await writeInPages(page)
  const first = pagedWriter(page).locator("#scene-write-" + project.scenes[0].blocks[0].id)
  await first.press("Control+Backslash")
  await pickReference(page, "World", "Second tide", "Second tide")
  await first.focus()
  await first.press("Home")
  await first.press("Shift+ArrowRight")
  const selection = () => first.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])
  const before = await selection()
  expect(before[1] - before[0]).toBe(1)
  await button(side(page), "Open in main view").click()
  const modal = page.locator(".script-world")
  await expect(modal.locator(".ce-inspector")).toContainText("Second tide")
  await button(modal, "Back · References").click()
  await expect(heading(page)).toHaveText("Second tide")
  await expect(first).toBeFocused()
  await expect.poll(selection).toEqual(before)
})

for (const [name, selector] of [
  ["Read the last name", ".obj-sheet > header > h2"],
  ["Compare the names", ".obj-details h2"],
  ["Lamp lit", ".variable-inspector h2"],
  ["Bus fare coins", ".bd-inspector h2"],
]) {
  test("paged writing opens the linked record and restores the selection · " + name, async ({
    page, signIn,
  }) => {
    await signIn(page, "editor")
    const project = await enter(page, example())
    await writeInPages(page)
    const first = pagedWriter(page).locator("#scene-write-" + project.scenes[0].blocks[0].id)
    await first.press("Control+Backslash")
    await pickReference(page, "World", name, name)
    await first.focus()
    await first.press("Home")
    await first.press("Shift+ArrowRight")
    const selection = () => first.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])
    const before = await selection()
    expect(before[1] - before[0]).toBe(1)
    await button(side(page), "Open in main view").click()
    const modal = page.locator(".script-world")
    await expect(modal.locator(selector).filter({ hasText: name })).toHaveText(name)
    await button(modal, "Back · References").click()
    await expect(heading(page)).toHaveText(name)
    await expect(first).toBeFocused()
    await expect.poll(selection).toEqual(before)
  })
}
