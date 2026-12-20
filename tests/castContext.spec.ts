import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1460, height: 920 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
async function enter(page: Page, p: Project) {
  const saved = await request(page, "save", { project: p })
  await button(page, "Refresh projects").click()
  await button(page, saved.title).click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("The Night Watch")
  return () => request(page, "get", { id: saved.id })
}
const panel = (page: Page) => page.locator(".cast-context")
const character = (page: Page) =>
  page.locator(".properties").getByRole("tab", { name: "Character", exact: true })
const line = (page: Page, id: string) => page.locator(".script-pane #b-" + id)
const title = (page: Page, name: string) => page.locator(".scene-link").filter({ hasText: name })
const picker = "Choose a character to pin"

test("inspect a listener or silent participant without recasting a line or losing the pin on a scene change", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  p.scenes[0].castIds = ["ida"]
  const current = await enter(page, p)
  const saved = await current()
  const first = p.scenes[0].blocks
  const view = panel(page)
  await line(page, first[2].id).click()
  await character(page).click()
  await expect(button(view, "New character arc")).toBeVisible()
  await expect(view.locator(".ci-key")).toHaveCount(0)
  await button(view, picker + " · Eli Ward").click()
  const people = page.getByRole("dialog", { name: picker })
  await expect(people.getByRole("button", { name: /Ida Finch/ })).toContainText("In this scene")
  await people.getByRole("button", { name: /Mara Vale/ }).click()
  await expect(view.locator(".ci-person")).toContainText("Listener")
  await expect(view.locator(".ci-key")).toContainText("Script order")
  await line(page, first[3].id).click()
  await expect(view.locator(".ci-person")).toContainText("Mara Vale")
  await expect(page.locator(".properties .id-line code")).toHaveText("mara")
  await title(page, "The Logbook").click()
  await expect(view.locator(".ci-person")).toContainText("Outside this scene")
  await expect(button(view, "Follow speaker · Mara Vale")).toBeVisible()
  await button(view, "Follow speaker · Mara Vale").click()
  await view.getByRole("combobox", { name: picker }).fill("Ida")
  await page.getByRole("option", { name: /Ida Finch/ }).click()
  await title(page, "The Night Watch").click()
  await line(page, first[2].id).click()
  await expect(view.locator(".ci-person")).toContainText("Ida Finch")
  await button(view, "Follow speaker · Ida Finch").click()
  await expect(view.locator(".ci-person")).toContainText("Eli Ward")
  await line(page, first[4].id).click()
  await expect(view.locator(".ci-person")).toContainText("Mara Vale")
  await button(view, "Pin character · Mara Vale").click()
  await line(page, first[2].id).click()
  await expect(view.locator(".ci-person")).toContainText("Mara Vale")
  await page.keyboard.press("Control+s")
  await expect(page.locator(".save-state")).toHaveText("Saved")
  expect(await current()).toEqual(saved)
  await page.reload()
  await button(page, p.title).click()
  await line(page, first[2].id).click()
  await character(page).click()
  await expect(panel(page).locator(".ci-person")).toContainText("Eli Ward")
})

for (const branch of ["Answer the call", "Check the logbook"]) {
  test("trace a character's last change on the path through " + branch, async ({ page, signIn }) => {
    await signIn(page, "editor")
    const p = example()
    const current = await enter(page, p)
    const answer = branch === "Answer the call"
    const player = page.locator(".player")
    await button(page, "Play").click()
    await button(player, branch).click()
    await button(player, "Continue").click()
    await button(player, "Edit path in script").click()
    await expect(page.locator(".flow-index")).toHaveText("3 / 3")
    const speech = p.scenes[3].blocks.find((b) => b.speaker === "mara")!
    await line(page, speech.id).click()
    await character(page).click()
    const view = panel(page)
    await expect(view.locator(".ci-key")).not.toContainText("Script order")
    const trust = view.locator(".ci-arcs article").filter({ hasText: "Trust in the caller" })
    await expect(trust).toContainText(answer ? "+4 → +2" : "-4 → +2")
    await expect(trust.locator(".ci-warning")).toHaveCount(answer ? 0 : 1)
    await expect(view.locator(".rel-scene")).toContainText(answer ? "Believes him" : "Suspects a trap")
    await expect(view.locator(".rel-scene")).not.toContainText(answer ? "Suspects a trap" : "Believes him")
    const motivation = "She fears that even the truth will not bring him back."
    await button(view, "Edit turning point · Trust in the caller").click()
    const dialog = page.getByRole("dialog", { name: "Edit turning point" })
    await dialog.getByLabel("Motivation").fill(motivation)
    await button(dialog, "Save").click()
    await expect(trust).toContainText(motivation)
    await expect
      .poll(
        async () =>
          (await current()).characterArcs![0].points.find((row) => row.sceneId === "stairs")?.motivation,
      )
      .toBe(motivation)
    await page.keyboard.press("Control+z")
    await expect(trust).toContainText("Mara wants someone to confirm what she heard.")
    await trust.locator(".ci-source").click()
    await expect(page.locator(".flow-index")).toHaveText("2 / 3")
    await expect(page.locator(".manuscript .scene-title")).toHaveText(
      answer ? "A Familiar Voice" : "The Logbook",
    )
    await expect(button(view, "Follow speaker · Mara Vale")).toBeVisible()
    await expect(trust).toContainText(answer ? "+1 → +4" : "+1 → -4")
    await expect(view.locator(".rel-scene")).toContainText("Younger sister →")
    await view.locator(".cast-context-scenes button").filter({ hasText: "Footsteps Below" }).click()
    await expect(page.locator(".flow-index")).toHaveText("3 / 3")
    await expect(trust).toContainText(answer ? "+4 → +2" : "-4 → +2")
  })
}

test("a repeat visit remembers the first meeting, and a newly blocked return suppresses stale history", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const watch = p.scenes[0]
  p.scenes[1].choices[0].target = watch.id
  p.scenes[1].choices[0].label = "Call again"
  await enter(page, p)
  const player = page.locator(".player")
  await button(page, "Play").click()
  await button(player, "Answer the call").click()
  await button(player, "Call again").click()
  await button(player, "Edit path in script").click()
  const bar = page.locator(".flow-bar")
  const position = bar.locator(".flow-index")
  await expect(position).toHaveText("3 / 3")
  await line(page, watch.blocks[4].id).click()
  await character(page).click()
  const view = panel(page)
  await button(view, "Pin character · Mara Vale").click()
  const trust = button(view, "Character arcs · Trust in the caller")
  await expect(trust).toContainText("+4 → +1")
  await expect(view.locator(".rel-scene")).toContainText("Believes him")
  const visits = view.locator(".cast-context-scenes button").filter({ hasText: watch.title })
  await expect(visits).toHaveCount(2)
  await visits.first().click()
  await expect(position).toHaveText("1 / 3")
  await expect(trust).toContainText("-2 → +1")
  await expect(view.locator(".rel-scene")).toContainText("Younger sister")
  await visits.last().click()
  await expect(position).toHaveText("3 / 3")
  await expect(trust).toContainText("+4 → +1")
  await button(bar, "Script path").click()
  const desk = page.getByRole("dialog", { name: "Script path", exact: true })
  await button(desk, "02 · A Familiar Voice").click()
  await button(desk, "Edit choice · Call again").click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await edit.getByLabel("Requires", { exact: true }).fill("unavailable")
  await button(edit, "Save").click()
  await expect(bar).toContainText("Choice locked")
  await expect(position).toHaveText("2 / 3")
  await expect(trust).toContainText("+1 → +4")
  await button(bar, "Script path").click()
  await button(desk, "03 · The Night Watch").click()
  await button(desk, "Edit this scene").click()
  await expect(position).toHaveText("3 / 3")
  await expect(view).toContainText("Outside the playable path")
  await expect(view.locator(".ci-arcs, .rel-scene")).toHaveCount(0)
  await expect(visits).toHaveCount(1)
  await page.keyboard.press("Control+z")
  await expect(trust).toContainText("+4 → +1")
  await expect(view.locator(".rel-scene")).toContainText("Believes him")
})

test("a new character arc and a turning point can be written without leaving the script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = example()
  const current = await enter(page, p)
  const view = panel(page)
  await line(page, p.scenes[0].blocks[2].id).click()
  await character(page).click()
  await button(view, "New character arc").click()
  const modal = page.getByRole("dialog")
  await modal.locator("input").first().fill("Memory of home")
  await button(modal, "Create").click()
  await button(view, "Add turning point · Memory of home").click()
  await modal.getByRole("textbox", { name: "Title*", exact: true }).fill("A familiar landmark")
  await modal.getByLabel("Motivation").fill("He is trying to picture his old street.")
  await button(modal, "Create").click()
  await expect(view).toContainText("A familiar landmark")
  const goals = view.getByLabel("Goals and motivation")
  await goals.fill("Get home before dawn")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await current()).characters.find((c) => c.id === "eli")?.profile?.goals)
    .toBe("Get home before dawn")
  const draft = await current()
  const newArc = draft.characterArcs!.find((a) => a.title === "Memory of home")!
  expect(newArc.characterId).toBe("eli")
  expect(newArc.points[0]).toMatchObject({
    sceneId: "watch",
    title: "A familiar landmark",
    motivation: "He is trying to picture his old street.",
  })
  expect(draft.scenes[0].blocks).toEqual(p.scenes[0].blocks)
  await expect(page.locator(".script-pane .scene-title")).toHaveText("The Night Watch")
})

for (const theme of ["light", "dark"]) {
  test("speaker names and initials stay legible with custom colors in " + theme, async ({ page, signIn }) => {
    await page.addInitScript((theme) => localStorage.setItem("preferences", JSON.stringify({ theme })), theme)
    await signIn(page, "editor")
    const p = example()
    p.characters.forEach((c, i) => { c.color = ["#FFFFFF", "#000000", "#FFF422"][i % 3] })
    const read = await enter(page, p)
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
    const labels = page.locator(".outline .initials:visible, .manuscript .speaker > span[title]:visible")
    await expect(page.locator(".outline .initials").first()).toBeVisible()
    await expect(page.locator(".manuscript .speaker > span[title]").first()).toBeVisible()
    // Resolve the browser's color mix and composite the tinted avatar over
    // its actual panel, including transparent button and ancestor layers.
    const samples = await labels.evaluateAll((nodes) => {
      const ctx = document.createElement("canvas").getContext("2d")!
      function luminance() {
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (n) => {
          const v = n / 255
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return nodes.map((node) => {
        const paint = (color: string) => {
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 1, 1)
        }
        const layers = []
        for (let el: Element | null = node; el; el = el.parentElement) layers.push(getComputedStyle(el).backgroundColor)
        paint("white")
        layers.reverse().forEach(paint)
        const paper = luminance()
        paint(getComputedStyle(node).color)
        const text = luminance()
        return { label: node.textContent, ratio: (Math.max(paper, text) + 0.05) / (Math.min(paper, text) + 0.05) }
      })
    })
    expect(samples.filter((item) => item.ratio < 4.5)).toEqual([])
    expect((await read()).characters.map((c) => c.color)).toEqual(p.characters.map((c) => c.color))
  })
}
