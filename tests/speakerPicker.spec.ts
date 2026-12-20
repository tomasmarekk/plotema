import { expect, type Page } from "@playwright/test"
import { makeBlock, makeProject, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1290, height: 840 },
})

function dialogue() {
  const project = makeProject("Night train", "The sleeper")
  project.characters = [
    { id: "conductor", name: "Jordan", description: "", color: "#da84a3" },
    { id: "pilot", name: "Ari", description: "", color: "#a4baff" },
    {
      id: "engineer",
      name: "Milena",
      description: "",
      color: "#98c2ac",
      profile: { aliases: "Renée Dupré, Night shift" },
    },
    { id: "guard", name: "Paul", description: "", color: "#ebb988" },
  ]
  project.scenes[0].castIds = ["guard"]
  project.scenes[0].blocks = [
    makeBlock("dialogue", "We missed the crossing.", "pilot"),
    {
      ...makeBlock("dialogue", "Not yet. Listen.", "engineer"),
      meta: {
        status: "final",
        voice: "recorded",
        translations: { fr: { text: "Pas encore.", status: "final" } },
      },
    },
  ]
  return project
}

async function request(page: Page, action: string, payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.editor.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function enter(page: Page, project: Project) {
  await request(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, project.title).click()
  await expect(page.locator(".scene-title")).toHaveText(project.scenes[0].title)
}

const line = (page: Page, n: number) => page.locator(".manuscript .paragraph textarea").nth(n - 1)
const picker = (page: Page) => page.getByRole("dialog", { name: "Change speaker", exact: true })
const filter = (page: Page) =>
  picker(page).getByRole("textbox", { name: "Find a speaker by name, alias or ID" })

test("speaker keyboard search respects composition, selected text, approvals and undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = dialogue()
  await enter(page, project)
  const cue = line(page, 1)
  const search = filter(page)
  await cue.focus()
  await cue.dispatchEvent("keydown", { key: "F2", code: "F2", isComposing: true })
  await expect(picker(page)).toHaveCount(0)
  await cue.press("F2")
  await expect(search).toBeFocused()
  await search.fill("renee dupre")
  await expect(picker(page).getByRole("menuitem", { name: "Milena" })).toBeVisible()
  await search.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true })
  await expect(search).toBeFocused()
  await search.press("Escape")
  await expect(cue).toBeFocused()
  await expect(button(page, "Choose speaker 1 · Ari")).toHaveText("Ari")

  const reply = line(page, 2)
  await reply.focus()
  await reply.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 7, "backward"))
  await reply.press("Control+2")
  await expect(search).toBeFocused()
  await expect(picker(page).getByText("Recent speakers", { exact: true })).toBeVisible()
  await expect(picker(page).getByRole("menuitem").first()).toHaveText("Ari")
  await search.press("ArrowDown")
  await search.press("Enter")
  await expect(reply).toBeFocused()
  await expect(button(page, "Choose speaker 2 · Paul")).toHaveText("Paul")
  const selection = await reply.evaluate((el) => {
    const area = el as HTMLTextAreaElement
    return [area.selectionStart, area.selectionEnd, area.selectionDirection]
  })
  expect(selection).toEqual([2, 7, "backward"])
  const saved = async () => (await request(page, "get", { id: project.id })).scenes[0].blocks[1]
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toMatchObject({
    ...project.scenes[0].blocks[1],
    speaker: "guard",
    meta: {
      status: "review",
      voice: "pickup",
      translations: { fr: { text: "Pas encore.", status: "review" } },
    },
  })
  await page.keyboard.press("Control+z")
  await expect(button(page, "Choose speaker 2 · Milena")).toHaveText("Milena")
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toMatchObject({ ...project.scenes[0].blocks[1] })
})

test("splitting a cue keeps the speaker and Enter alternates the actual speakers", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = dialogue()
  await enter(page, project)
  const reply = line(page, 2)
  await reply.focus()
  await reply.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(9, 9))
  await reply.press("Enter")
  await expect(line(page, 3)).toBeFocused()
  await expect(line(page, 3)).toHaveValue("Listen.")
  await expect(button(page, "Choose speaker 3 · Milena")).toHaveText("Milena")
  await line(page, 3).press("End")
  await line(page, 3).press("Enter")
  await expect(line(page, 4)).toBeFocused()
  await expect(button(page, "Choose speaker 4 · Ari")).toHaveText("Ari")
  await line(page, 4).press("Control+3")
  await line(page, 4).fill("(very quietly)")
  await line(page, 4).press("Enter")
  await expect(line(page, 5)).toBeFocused()
  await expect(button(page, "Choose speaker 5 · Milena")).toHaveText("Milena")
})

test("large casts remain searchable, and creating a character starts from the typed name", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = dialogue()
  for (let i = 1; i <= 200; i++)
    project.characters.push({
      id: "extra-" + i,
      name: "Passenger " + i,
      description: "",
      color: "#abb4ce",
    })
  await enter(page, project)
  await page.setViewportSize({ width: 390, height: 700 })
  await button(page, "Choose speaker 1 · Ari").click()
  await expect(filter(page)).toBeFocused()
  const options = picker(page).getByRole("menuitem")
  expect(await options.count()).toBeLessThan(50)
  await filter(page).fill("extra-200")
  await picker(page).getByRole("menuitem", { name: "Passenger 200" }).click()
  await expect(line(page, 1)).toBeFocused()
  await expect(button(page, "Choose speaker 1 · Passenger 200")).toHaveText("Passenger 200")
  await line(page, 1).press("F2")
  await filter(page).fill("Kim")
  await picker(page).getByRole("menuitem", { name: "New character", exact: true }).click()
  const create = page.getByRole("dialog", { name: "New character" })
  await expect(create.getByLabel("Name", { exact: true })).toHaveValue("Kim")
  await button(create, "Save").click()
  await expect(button(page, "Choose speaker 1 · Kim")).toHaveText("Kim")
  await expect(line(page, 1)).toBeFocused()
})

test("voice placement keeps the actor, restores focus and reopens approved work until undo", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = dialogue()
  await enter(page, project)
  const reply = line(page, 2)
  const cue = page.getByRole("button", { name: /^Choose speaker 2 · .+$/ })
  const saved = async () => (await request(page, "get", { id: project.id })).scenes[0].blocks[1]
  await reply.focus()
  await reply.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 7, "backward"))
  await reply.press("F2")
  const menu = picker(page).locator(".speaker-delivery .select__trigger")
  await menu.click()
  await page.getByRole("option", { name: /Voice-over/ }).click()
  await expect(reply).toBeFocused()
  await expect(cue).toHaveText("Milena (V.O.)")
  expect(await reply.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([
    2, 7,
  ])
  await reply.press("Control+s")
  await expect.poll(saved).toMatchObject({
    ...project.scenes[0].blocks[1],
    cueExtension: "(V.O.)",
    meta: {
      status: "review",
      voice: "pickup",
      translations: { fr: { text: "Pas encore.", status: "review" } },
    },
  })
  await reply.press("Control+z")
  await expect(cue).toHaveText("Milena")
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toEqual(project.scenes[0].blocks[1])
  await cue.click()
  await menu.click()
  await page.getByRole("option", { name: /Off screen/ }).click()
  await expect(cue).toHaveText("Milena (O.S.)")
  await reply.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(9, 9))
  await reply.press("Enter")
  await expect(button(page, "Choose speaker 3 · Milena (O.S.)")).toHaveText("Milena (O.S.)")
  await line(page, 3).press("Control+3")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: project.id })).scenes[0].blocks[2]?.kind)
    .toBe("parenthetical")
  await cue.click()
  await menu.click()
  await page.getByRole("option", { name: "No extension" }).click()
  await expect(cue).toHaveText("Milena")
})

test("a speaker appears above an imported direction and the picker still targets the dialogue", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = dialogue()
  const blocks = project.scenes[0].blocks
  blocks[1].cueExtension = "(ON RADIO)"
  blocks.splice(1, 0, makeBlock("parenthetical", "(through static)", "engineer"))
  await enter(page, project)
  const cue = page.getByRole("button", { name: /^Choose speaker 3 · .+$/ })
  await expect(cue).toHaveText("Milena (ON RADIO)")
  const top = await cue.boundingBox()
  const direction = await line(page, 2).boundingBox()
  expect(top!.y + top!.height).toBeLessThanOrEqual(direction!.y + 1)
  await cue.click()
  await filter(page).fill("Jordan")
  await filter(page).press("Enter")
  await expect(line(page, 3)).toBeFocused()
  await expect(cue).toHaveText("Jordan (ON RADIO)")
  await line(page, 3).press("Control+s")
  await expect.poll(async () => {
    const saved = await request(page, "get", { id: project.id })
    return saved.scenes[0].blocks.map((b) => b.speaker)
  }).toEqual(["pilot", "conductor", "conductor"])
  await line(page, 3).press("Control+z")
  await expect(cue).toHaveText("Milena (ON RADIO)")
})

function longSpeech() {
  const p = dialogue()
  const [first, second] = p.scenes[0].blocks
  p.scenes[0].blocks = [
    first,
    makeBlock("parenthetical", "(through static)", "engineer"),
    { ...second, cueExtension: "(ON RADIO)" },
    makeBlock("parenthetical", "a pause"),
    {
      ...makeBlock("dialogue", "Follow the wire.", "engineer"),
      cueExtension: "(ON RADIO)",
      meta: { status: "final" },
    },
    { ...makeBlock("dialogue", "Stop.", "engineer"), cueExtension: "(V.O.)" },
  ]
  return p
}

const whole = (page: Page) => button(picker(page), "Whole speech · 2")

test("a whole speech changes actor, linked directions and approvals together and undoes once", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = longSpeech()
  const original = project.scenes[0].blocks
  const saved = async () => (await request(page, "get", { id: project.id })).scenes[0].blocks
  await enter(page, project)
  await expect(page.locator(".manuscript button.speaker")).toHaveCount(3)
  const reply = line(page, 5)
  await reply.press("F2")
  await expect(filter(page)).toBeFocused()
  await expect(whole(page)).toHaveAttribute("aria-pressed", "false")
  await whole(page).click()
  await expect(filter(page)).toBeFocused()
  await expect(page.locator("[data-speech-target]")).toHaveCount(4)
  await expect(picker(page).locator(".speaker-scope").getByRole("status")).toHaveText(
    "Lines 2–5 · Final lines or translations 2 · Recorded 1",
  )
  await filter(page).pressSequentially("Jordan")
  await filter(page).press("Enter")
  await expect(reply).toBeFocused()
  await expect(button(page, "Choose speaker 3 · Jordan (ON RADIO)")).toHaveText("Jordan (ON RADIO)")
  await expect(page.locator("[data-speech-target]")).toHaveCount(0)
  await reply.press("Control+s")
  await expect
    .poll(saved)
    .toMatchObject([
      original[0],
      { ...original[1], speaker: "conductor" },
      {
        ...original[2],
        speaker: "conductor",
        meta: {
          status: "review",
          voice: "pickup",
          translations: { fr: { text: "Pas encore.", status: "review" } },
        },
      },
      original[3],
      { ...original[4], speaker: "conductor", meta: { status: "review" } },
      original[5],
    ])
  await page.keyboard.press("Control+z")
  await expect(button(page, "Choose speaker 3 · Milena (ON RADIO)")).toHaveText("Milena (ON RADIO)")
  await page.keyboard.press("Control+s")
  await expect.poll(saved).toEqual(original)
})

test("a speech can be assigned to a new character or selected with its directions as a passage", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = longSpeech()
  await enter(page, project)
  await button(page, "Choose speaker 5 · Milena (ON RADIO)").click()
  await whole(page).click()
  await filter(page).fill("Kim")
  await picker(page).getByRole("menuitem", { name: "New character", exact: true }).click()
  const create = page.getByRole("dialog", { name: "New character" })
  await expect(create.getByLabel("Name", { exact: true })).toHaveValue("Kim")
  await button(create, "Save").click()
  await expect(button(page, "Choose speaker 3 · Kim (ON RADIO)")).toHaveText("Kim (ON RADIO)")
  await expect(button(page, "Choose speaker 5 · Kim (ON RADIO)")).toHaveText("Kim (ON RADIO)")
  await expect(button(page, "Choose speaker 6 · Milena (V.O.)")).toHaveText("Milena (V.O.)")
  await expect(line(page, 5)).toBeFocused()
  await page.keyboard.press("Control+z")
  await expect(button(page, "Choose speaker 3 · Milena (ON RADIO)")).toHaveText("Milena (ON RADIO)")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await request(page, "get", { id: project.id })).characters)
    .toEqual(project.characters)
  await page.locator(".manuscript .paragraph").nth(3).locator("button.grip").click()
  await page.getByRole("menuitem", { name: "Select whole speech", exact: true }).click()
  const selected = page.locator(".passage-row[data-included=true]")
  await expect(selected).toHaveCount(4)
  await expect(selected.first()).toContainText("through static")
  await expect(selected.last()).toContainText("Follow the wire.")
})

test("speech delivery is scoped, reopens for one line and keeps rapid typing on the current line", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = longSpeech()
  await enter(page, project)
  await page.setViewportSize({ width: 390, height: 700 })
  const reply = line(page, 5)
  await reply.press("End")
  await reply.press("F2")
  await whole(page).click()
  await picker(page).locator(".speaker-delivery .select__trigger").click()
  await page.getByRole("option", { name: /Off screen/ }).click()
  await expect(button(page, "Choose speaker 3 · Milena (O.S.)")).toHaveText("Milena (O.S.)")
  await expect(button(page, "Choose speaker 5 · Milena (O.S.)")).toHaveText("Milena (O.S.)")
  await expect(button(page, "Choose speaker 6 · Milena (V.O.)")).toHaveText("Milena (V.O.)")
  await reply.press("F2")
  await expect(whole(page)).toHaveAttribute("aria-pressed", "false")
  await page.setViewportSize({ width: 785, height: 385 })
  await whole(page).click()
  const bounds = await picker(page).boundingBox()
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(385)
  await expect(picker(page).locator(".speaker-scroll")).toBeInViewport({ ratio: 0.95 })
  await button(picker(page), "Line 5").click()
  await filter(page).fill("Paul")
  await page.keyboard.press("Enter")
  await page.keyboard.type(" Go.")
  await expect(reply).toHaveValue("Follow the wire. Go.")
  await expect(button(page, "Choose speaker 5 · Paul (O.S.)")).toHaveText("Paul (O.S.)")
  await expect(button(page, "Choose speaker 3 · Milena (O.S.)")).toHaveText("Milena (O.S.)")
  await expect(page.locator(".manuscript button.speaker")).toHaveCount(4)
})
