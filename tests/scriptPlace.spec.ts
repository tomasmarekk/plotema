import { expect, type Locator, type Page } from "@playwright/test"
import { makeBlock, makeProject, makeScene, type Project } from "../src/model"
import { scriptPlaceKey } from "../src/scriptPlace"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 900 },
})

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function open(page: Page) {
  const project = makeProject("Off season", "Harbor")
  const scene = makeScene("Clifftop")
  scene.blocks = [makeBlock("action", "Surf."), makeBlock("action", "A lone skiff disappears.")]
  project.scenes.push(scene)
  const saved = await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await page.evaluate(({ id, scenes }) => sessionStorage.setItem("scene/" + id, scenes[1].id), saved)
  await button(page, saved.title).click()
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Clifftop")
  return saved
}

async function resume(page: Page, enabled: boolean) {
  await button(page, "Settings").click()
  const settings = page.getByRole("dialog", { name: "Settings" })
  const checkbox = settings.getByRole("checkbox", { name: "Resume at my last edit" })
  await expect(checkbox).toBeChecked({ checked: !enabled })
  await checkbox.press("Space")
  await expect(checkbox).toBeChecked({ checked: enabled })
  await button(settings, "Close").click()
  await expect(settings).toHaveCount(0)
}

const line = (page: Page, id: string) => page.locator(".manuscript #b-" + id)
const savedPlace = (page: Page, project: Project) =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    scriptPlaceKey(project.id, users.editor.username),
  )
const selection = (node: Locator) =>
  node.evaluate((input: HTMLTextAreaElement) => [
    input.selectionStart,
    input.selectionEnd,
    input.selectionDirection,
  ])

async function expectSettledPosition(input: Locator) {
  // The target mounts first. Intersecting groups above it then replace
  // estimated heights with actual paragraph heights on subsequent frames.
  await input.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  await expect(input).toBeInViewport()
}

async function mark(page: Page, project: Project) {
  const scene = project.scenes[1]
  const id = scene.blocks[1].id
  const input = line(page, id)
  await input.focus()
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 12, "backward"))
  await expect
    .poll(() => savedPlace(page, project))
    .toEqual({
      sceneId: scene.id,
      blockId: id,
      start: 2,
      end: 12,
      direction: "backward",
    })
  return input
}

async function reopen(page: Page, project: Project) {
  await page.evaluate((id) => sessionStorage.removeItem("scene/" + id), project.id)
  await page.reload()
  await button(page, project.title).click()
}

test("opt-in restores a selection across reopen without history writes and clears it when disabled", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  const input = line(page, project.scenes[1].blocks[1].id)
  await input.focus()
  await input.blur()
  expect(await savedPlace(page, project)).toBeNull()
  await resume(page, true)
  await mark(page, project)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Dialogue", exact: true }).click()
  await reopen(page, project)
  await expect(input).toBeFocused()
  expect(await selection(input)).toEqual([2, 12, "backward"])
  expect(await request(page, "get", { id: project.id })).toEqual(project)
  await input.press("Delete")
  await expect(input).toHaveValue("A  disappears.")
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(project.scenes[1].blocks[1].text)
  await resume(page, false)
  expect(await savedPlace(page, project)).toBeNull()
  await reopen(page, project)
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Harbor")
  await expect(page.locator(".manuscript textarea:focus")).toHaveCount(0)
})

test("a moved paragraph is restored in a windowed scene without opening a compact keyboard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  const input = await mark(page, project)
  const moved = project.scenes[1].blocks.pop()!
  project.scenes[0].blocks = [
    ...Array.from({ length: 164 }, (_, i) => makeBlock("action", "Wave " + i)),
    moved,
  ]
  await request(page, "save", { project })
  await page.setViewportSize({ width: 390, height: 844 })
  await reopen(page, project)
  await expect(page.locator(".manuscript .scene-title")).toHaveText("Harbor")
  await expectSettledPosition(input)
  await expect.poll(() => selection(input)).toEqual([2, 12, "backward"])
  await expect(input).not.toBeFocused()
})

test("the resumed selection stays in view as a long continuous scene measures its paragraphs", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("preferences"))
      localStorage.setItem("preferences", JSON.stringify({ scriptView: "all", writing: "manual" }))
  })
  await signIn(page, "editor")
  const project = await open(page)
  await resume(page, true)
  const input = await mark(page, project)
  const scene = project.scenes[1]
  const paragraph = scene.blocks[1]
  scene.blocks = Array.from({ length: 188 }, (_, i) =>
    i === 156 ? paragraph : makeBlock("action", "Surf breaks over the seawall. " + i),
  )
  project.scenes.push(makeScene("Low tide"))
  await request(page, "save", { project })
  await reopen(page, project)
  await expect(page.locator(".flow-bar")).toBeVisible()
  await expect(input).toBeFocused()
  await expectSettledPosition(input)
  expect(await selection(input)).toEqual([2, 12, "backward"])
  await page.keyboard.type("ship")
  await expect(input).toHaveValue("A ship disappears.")
  await page.keyboard.press("Control+z")
  await expect(input).toHaveValue(paragraph.text)
})
