import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { button, test, users } from "./accountServer"
import { makeBlock, makeProject, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})
const grid = (page: Page) => page.locator(".production-grid:not(.pg-compact)")
const form = (page: Page) => page.getByRole("dialog", { name: "Paste rows", exact: true })
const field = (page: Page) => form(page).getByRole("textbox", { name: "Cells from a spreadsheet" })
const compare = (page: Page) => button(form(page), "Compare changes").click()
const apply = (page: Page) => button(form(page), "Apply selected edits").click()
async function mark(page: Page, id: string) {
  const marker = grid(page).getByRole("checkbox", { name: "Line ID · " + id, exact: true })
  await marker.press("Space")
  await expect(marker).toBeChecked()
}

async function call<T = Project>(
  page: Page, action: string, payload: object, actor: "editor" | "admin" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function open(page: Page, count = 3, sceneCount = 1) {
  const script = makeProject("Northbound", "Platform nine")
  script.characters = [
    { id: "jo", name: "Jo Reid", description: "", color: "#c8c0ff" },
    { id: "ash", name: "Ash", description: "", color: "#84cebe" },
  ]
  const words = ["The platform is empty.", "Wait for the signal.", "Do you hear that?"]
  script.scenes[0].blocks = Array.from({ length: count }, (_, i) => ({
    ...makeBlock("dialogue", words[i] ?? "Cue " + (i + 1), i % 2 ? "ash" : "jo"),
    id: "line" + (i + 1),
    ...(i === 0
      ? {
          meta: {
            direction: "Softly",
            voice: "recorded" as const,
            status: "final" as const,
            translations: { fr: { text: "Personne.", status: "final" as const } },
          },
        }
      : {}),
  }))
  if (sceneCount > 1) {
    const source = script.scenes[0]
    script.scenes = Array.from({ length: sceneCount }, (_, i) => ({
      ...source,
      id: "scene" + i,
      title: "Take " + (i + 1),
      blocks: source.blocks.slice((i * count) / sceneCount, ((i + 1) * count) / sceneCount),
      choices:
        i + 1 === sceneCount
          ? []
          : [{ id: "choice" + i, label: "", condition: "", effect: "", target: "scene" + (i + 1) }],
    }))
  }
  const saved = await call(page, "save", { project: script })
  await button(page, "Refresh projects").click()
  await button(page, script.title).click()
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  await button(grid(page), "Paste rows").waitFor()
  return { saved, head: () => call(page, "get", { id: saved.id }) }
}
async function shot(page: Page, name: string) {
  if (process.env.PLOTEMA_GRID_SHOTS !== "1") return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/dialogue-paste-" + name + ".png", animations: "disabled" })
}
async function fits(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  const modal = form(page)
  await expect(modal.locator("footer button").last()).toBeInViewport({ ratio: 0.99 })
  await expect
    .poll(() =>
      modal.evaluate((root) => {
        const box = root.getBoundingClientRect()
        const search = root.querySelector(".gp-search")
        if (search) {
          const icon = search.querySelector("svg")!.getBoundingClientRect()
          const input = search.querySelector("input")!.getBoundingClientRect()
          const area = search.getBoundingClientRect()
          if (
            icon.width < 14 ||
            icon.left < area.left ||
            icon.right > input.left ||
            input.width < 110 ||
            input.right > area.right + 1
          )
            return false
        }
        return (
          root.scrollWidth <= root.clientWidth + 1 &&
          Array.from(root.querySelectorAll("footer button")).every((button) => {
            const r = button.getBoundingClientRect()
            return r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right
          })
        )
      }),
    )
    .toBe(true)
}
for (const preview of [false, true]) {
  test("recover a Full paste on access loss · spreadsheet " + (preview ? "selection" : "input"), async ({
    page, browser, signIn,
  }) => {
    const admin = await browser.newPage()
    try {
      await signIn(admin, "admin")
      await page.bringToFront()
      await signIn(page, "editor")
      const { saved } = await open(page)
      const { id, revision } = saved
      await button(grid(page), "Translation · Source").click()
      await page.getByRole("menuitem", { name: "Français", exact: true }).click()
      await mark(page, "line1")
      await mark(page, "line3")
      await button(grid(page), "Paste rows").click()
      const modal = form(page)
      await modal.locator(".select__trigger").first().click()
      await page.getByRole("option", { name: "Use selected rows in grid order" }).click()
      const text = "Traduction\nAttends le train.\nAu quai 🌊"
      await field(page).fill(text)
      await modal.getByRole("checkbox", { name: "First row contains headings" }).press("Space")
      if (preview) {
        await compare(page)
        const first = modal.getByRole("checkbox", { name: "Row 2 · line1" })
        await first.press("Space")
        await expect(first).not.toBeChecked()
      }
      const { version } = await call<{ version: number }>(admin, "projectAccess", { id }, "admin")
      await call(admin, "updateProjectAccess", { id, version, owner: users.admin.username, members: [] }, "admin")
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      await expect(modal).toHaveCount(0)
      const recover = button(page, "Download draft")
      await expect(recover).toBeVisible()
      const file = page.waitForEvent("download")
      await recover.click()
      expect(JSON.parse(await readFile(await (await file).path(), "utf8"))).toEqual({
        id, revision, lineIds: ["line1", "line3"], text, columns: ["translation"], ordered: true,
        header: true, locale: "fr", ...(preview ? { picks: ["line3"] } : {}),
      })
      expect(await call(admin, "get", { id }, "admin")).toEqual(saved)
    } finally {
      await admin.close()
    }
  })
}

test("a keyed spreadsheet round trip previews directions and pickups and undoes as one revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head } = await open(page)
  await button(grid(page), "Paste rows").click()
  const modal = form(page)
  await field(page).fill(
    "ID\tNew text\tDirection\nline3\tWas that the whistle?\t\nline1\tThe last train has gone.\tOver the wind\nline2\t\tHold for the bell",
  )
  await modal.getByRole("checkbox", { name: "First row contains headings" }).press("Space")
  await compare(page)
  await expect(modal.getByRole("alert")).toContainText("number of columns")
  await button(modal, "Add column").click()
  await shot(page, "input")
  await fits(page, 320, 560)
  await fits(page, 1440, 910)
  await compare(page)
  await expect(modal.locator(".gp-row")).toHaveCount(3)
  await expect(modal.locator(".gp-stats")).toContainText("Pickup · 1")
  await expect(modal.locator(".gp-stats")).toContainText("Recheck approvals · 1")
  await shot(page, "review")
  await modal.getByRole("checkbox", { name: "Row 2 · line3" }).press("Space")
  expect(await head()).toEqual(saved)
  await fits(page, 320, 560)
  await fits(page, 390, 780)
  await shot(page, "narrow")
  await fits(page, 1440, 910)
  await apply(page)
  await expect(modal).toBeHidden()
  const changed = await head()
  expect(changed.revision).toBe(saved.revision + 1)
  expect(changed.scenes[0].blocks[0]).toMatchObject({
    text: "The last train has gone.",
    meta: {
      direction: "Over the wind",
      voice: "pickup",
      status: "review",
      translations: { fr: { status: "review" } },
    },
  })
  expect(changed.scenes[0].blocks[1].meta?.direction).toBe("Hold for the bell")
  expect(changed.scenes[0].blocks[2]).toEqual(saved.scenes[0].blocks[2])
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await head()).scenes).toEqual(saved.scenes)
})

test("the key can follow an excluded reference and a text column", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { head, saved } = await open(page)
  await button(grid(page), "Paste rows").click()
  const modal = form(page)
  await field(page).fill("Ash\tSteady.\tline2\nJo\tListen.\tline3")
  await button(modal, "Add column").click()
  const columns = modal.locator(".gp-col")
  await columns.nth(2).locator(".select__trigger").click()
  await page.getByRole("option", { name: "Line ID", exact: true }).click()
  await expect(columns.nth(2)).toContainText("Line ID")
  await columns.first().locator(".select__trigger").click()
  await page.getByRole("option", { name: "Excluded", exact: true }).click()
  await compare(page)
  await expect(modal.locator(".gp-row code")).toHaveText(["line2", "line3"])
  await apply(page)
  await expect(modal).toBeHidden()
  const expected = saved.scenes[0].blocks
  expected[1].text = "Steady."
  expected[2].text = "Listen."
  expect((await head()).scenes[0].blocks).toEqual(expected)
})

test("remove translations from a mixed selection and undo the batch without changing source approval", async ({
  page, signIn,
}) => {
  await signIn(page, "editor")
  const { head, saved } = await open(page, 45)
  await button(grid(page), "Translation · Source").click()
  await page.getByRole("menuitem", { name: "Français", exact: true }).click()
  await mark(page, "line1")
  await grid(page).locator(".pagination button").last().click()
  await mark(page, "line44")
  await expect(grid(page).getByRole("checkbox", { name: "Line ID · line41", exact: true })).not.toBeChecked()
  const action = button(grid(page), "Remove translations · fr")
  const modal = page.getByRole("dialog", { name: "Remove translations · fr · 2" })
  await action.click()
  await expect(modal).toContainText("Lines · 1 / 2")
  await expect(modal).toContainText("Final · 1")
  await button(modal, "Cancel").click()
  await expect(grid(page).locator(".pg-bulk")).toContainText("· 2")
  expect((await head()).scenes).toEqual(saved.scenes)
  await action.click()
  await button(modal, "Delete").click()
  await expect(modal).toBeHidden()
  await page.keyboard.press("Control+s")
  const expected = structuredClone(saved.scenes)
  delete expected[0].blocks[0].meta!.translations!.fr
  await expect.poll(async () => (await head()).scenes).toEqual(expected)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await head()).scenes).toEqual(saved.scenes)
})

test("ordered translations respect checked lines and blank cells even on the next grid page", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head, saved } = await open(page, 45)
  await button(grid(page), "Translation · Source").click()
  await page.getByRole("menuitem", { name: "Français", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Français", exact: true })).toBeHidden()
  const row = (n: number) => grid(page).locator('[data-line-id="line' + n + '"]')
  await row(1).locator(".pg-mark [data-slot=checkbox-control]").click()
  await expect(row(1).getByRole("checkbox")).toBeChecked()
  await mark(page, "line2")
  await grid(page).locator(".pagination button").last().click()
  await row(41).focus()
  for (const n of [42, 43, 44]) {
    await page.keyboard.press("ArrowDown")
    await expect(row(n)).toBeFocused()
  }
  await page.keyboard.press("Space")
  await expect(row(44).getByRole("checkbox")).toBeChecked()
  await expect(row(41).getByRole("checkbox")).not.toBeChecked()
  await button(grid(page), "Paste rows").click()
  const modal = form(page)
  await modal.locator(".select__trigger").first().click()
  await page.getByRole("option", { name: "Use selected rows in grid order" }).click()
  await field(page).fill("Attention.\nLe train arrive.")
  await compare(page)
  await expect(modal.getByRole("alert")).toContainText("number of rows")
  await field(page).fill("Attention.\n\nLe train arrive.")
  await compare(page)
  await expect(modal.locator(".gp-row")).toHaveCount(2)
  await expect(modal.locator(".gp-row code")).toHaveText(["line1", "line44"])
  await apply(page)
  await expect(modal).toBeHidden()
  const lines = (await head()).scenes[0].blocks
  expect(lines[0].meta).toMatchObject({
    voice: "recorded",
    status: "final",
    translations: { fr: { text: "Attention.", status: "draft" } },
  })
  expect(lines[1]).toEqual(saved.scenes[0].blocks[1])
  expect(lines[43].meta?.translations?.fr?.text).toBe("Le train arrive.")
})

test("a filtered paste refuses mismatched IDs, keeps its source on conflict and asks before discard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head } = await open(page)
  await grid(page).locator(".pg-query input").fill("empty")
  await expect(grid(page).locator("tr[data-line-id]")).toHaveCount(1)
  await button(grid(page), "Paste rows").click()
  const modal = form(page)
  await field(page).fill("line2\tA different line.")
  await compare(page)
  await expect(modal.getByRole("alert")).toContainText("outside this selection")
  const source = "line1\tThe train is late."
  await field(page).fill(source)
  await compare(page)
  await expect(modal.locator(".gp-row")).toHaveCount(1)
  const newer = await call(page, "save", { project: { ...saved, title: "Last train" } })
  await apply(page)
  await expect(modal.getByRole("alert")).toContainText("The project changed")
  await button(modal, "Back").click()
  await expect(field(page)).toHaveValue(source)
  await button(modal, "Close").click()
  const discard = page.getByRole("dialog", { name: "Discard pasted rows?" })
  await button(discard, "Cancel").click()
  await expect(field(page)).toHaveValue(source)
  expect(await head()).toEqual(newer)
})

test("review search keeps independent selections across pages and excludes only matches", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { saved, head } = await open(page, 65)
  const modal = form(page)
  await button(grid(page), "Paste rows").click()
  await field(page).fill(
    Array.from({ length: 65 }, (_, i) => "line" + (i + 1) + "\tNew " + (i + 1)).join("\n"),
  )
  await compare(page)
  await expect(modal.locator(".gp-row")).toHaveCount(24)
  await modal.locator(".gp-list").evaluate((node) => (node.scrollTop = node.scrollHeight))
  await modal.locator(".pagination button").last().click()
  await expect(modal.locator(".gp-list")).toHaveJSProperty("scrollTop", 0)
  await modal.getByRole("checkbox", { name: "Row 25 · line25" }).press("Space")
  await modal.locator(".gp-search svg").click()
  await page.keyboard.type("New 6")
  await expect(modal.locator(".gp-row")).toHaveCount(7)
  await modal.getByRole("checkbox", { name: /Select all matches/ }).press("Space")
  await modal.locator(".gp-search input").fill("")
  await apply(page)
  await expect(modal).toBeHidden()
  const lines = (await head()).scenes[0].blocks
  for (const [i, b] of lines.entries()) {
    const n = i + 1
    expect(b.text).toBe(n === 25 || String(n).startsWith("6") ? saved.scenes[0].blocks[i].text : "New " + n)
  }
})

test("reverse 20,000 rows and exclude one by searching the proposed text in a narrow light window", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const count = 20000
  const { head, saved } = await open(page, count, 400)
  await button(page, "Settings").click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Dark / })
    .click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await button(page.getByRole("dialog", { name: "Settings" }), "Close").click()
  await button(grid(page), "Paste rows").click()
  const modal = form(page)
  const data = Array.from(
    { length: count },
    (_, i) => "line" + (count - i) + "\tRevised recording cue " + (count - i) + ".",
  ).join("\n")
  await field(page).fill(data)
  await compare(page)
  await expect(modal.locator(".gp-row")).toHaveCount(24, { timeout: 30000 })
  await expect(modal.locator("footer")).toContainText("20000")
  await fits(page, 320, 590)
  await modal.locator(".gp-search svg").click()
  await page.keyboard.type("cue 10001.")
  await expect(modal.locator(".gp-row code")).toHaveText(["line10001"])
  await modal.getByRole("checkbox", { name: /Select all matches/ }).press("Space")
  await expect(modal.locator("footer")).toContainText("19999")
  await shot(page, "20k-light-" + browserName)
  await fits(page, 1440, 910)
  await modal.locator(".gp-search input").fill("")
  await expect(modal.locator(".gp-row")).toHaveCount(24)
  await apply(page)
  await expect(modal).toBeHidden({ timeout: 30000 })
  const current = await head()
  expect(current.revision).toBe(saved.revision + 1)
  const blocks = current.scenes.flatMap((s) => s.blocks)
  expect(blocks.length).toBe(count)
  const mismatches = blocks.filter(
    (b, i) =>
      b.id !== "line" + (i + 1) ||
      b.text !== (i === 10000 ? "Cue 10001" : "Revised recording cue " + (i + 1) + "."),
  )
  expect(mismatches.slice(0, 3)).toEqual([])
})
