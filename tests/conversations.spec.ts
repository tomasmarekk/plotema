import { expect, type Page } from "@playwright/test"
import { example } from "../src/example"
import { type Project, makeChoice, makeProject, makeScene } from "../src/model"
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
  await button(page.getByRole("dialog"), "Conversations").click()
  const desk = page.locator(".ch")
  await expect(desk).toBeVisible()
  const read = () => request(page, "get", { id: p.id })
  return { desk, read }
}
const modal = (page: Page) => page.getByRole("dialog")
const ask = "Who left the key?"
const why = "Why did he leave it?"
function sample() {
  const project = makeProject("Signal box", "Waiting room")
  const hub = project.scenes[0]
  const reply = makeScene("The stationmaster"),
    end = makeScene("Departure")
  reply.blocks[0].text = "The stationmaster left it this morning."
  const first = { ...makeChoice(reply.id, ask), once: true }
  const second = {
    ...makeChoice(reply.id, why),
    prior: { mode: "all" as const, tests: [{ choice: first.id, taken: true }] },
  }
  hub.choices = [first, second, makeChoice(end.id, "Board the train")]
  reply.choices = [makeChoice(hub.id, "Ask another")]
  project.scenes.push(reply, end)
  return project
}

test("write a linked exchange in a single change and undo the entire outline insertion", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const project = makeProject("Night train", "Lost property")
  project.characters = example().characters.slice(0, 1)
  const { desk, read } = await open(page, project)
  await button(desk, "New topics").click()
  const form = modal(page)
  const cards = form.locator(".ch-card")
  const first = cards.first()
  await first.getByLabel("Question or prompt").fill(ask)
  await first.getByRole("combobox", { name: "Reply speaker" }).fill("Mara")
  await page.getByRole("option").filter({ hasText: "Mara Vale" }).click()
  await first.getByRole("textbox", { name: /^Reply\*?$/ }).fill("My brother.")
  await button(form, "Add another topic").click()
  const second = cards.nth(1)
  await expect(second.getByRole("combobox", { name: "Reply speaker" })).toHaveValue("Mara Vale")
  await second.getByLabel("Question or prompt").fill(ask)
  await second.getByRole("textbox", { name: /^Reply\*?$/ }).fill("To make sure I came back.")
  await expect(button(form, "Create topics")).toBeDisabled()
  await second.getByLabel("Question or prompt").fill(why)
  await second.getByRole("combobox", { name: "Ask after" }).fill("key")
  await page.getByRole("option").filter({ hasText: ask }).click()
  await expect(button(form, "Remove draft").first()).toBeDisabled()
  await form.getByLabel("Ending scene title").fill("Departure")
  await button(form, "Create topics").click()
  await expect(form).toHaveCount(0)
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await expect.poll(async () => (await read()).scenes.length).toBe(4)
  const p = await read()
  const [hub, a, b, end] = p.scenes
  expect(hub.choices.map((c) => c.target)).toEqual([a.id, b.id, end.id])
  expect(hub.choices[1].prior).toEqual({ mode: "all", tests: [{ choice: hub.choices[0].id, taken: true }] })
  expect(b.blocks[0]).toMatchObject({ kind: "dialogue", speaker: "mara", text: "To make sure I came back." })
  expect(a.choices[0].target).toEqual(hub.id)
  expect(b.choices[0].target).toEqual(hub.id)
  expect(p.outline?.[1]).toMatchObject({ type: "group", kind: "conversation", title: "Lost property" })
  await page.keyboard.press("Control+z")
  await expect(desk.locator(".ch-item")).toHaveCount(0)
  await page.keyboard.press("Control+s")
  await expect.poll(async () => (await read()).scenes).toEqual(project.scenes)
  expect((await read()).outline).toBeUndefined()
  await page.keyboard.press("Control+Shift+z")
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await button(desk, "Open reply in script").click()
  await expect(page.locator(".scene-title")).toHaveText(ask)
  await button(page, "Edit conversation").click()
  await expect(desk.locator(".ch-item")).toContainText("Back to topics")
})

test("rehearse a shared answer, rewind the decision and continue from that exact path in Play", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk } = await open(page, sample())
  await expect(desk.locator(".ch-inspector")).toContainText("This reply is shared")
  await button(desk, "Rehearse").click()
  const answer = (q: string) =>
    desk.locator(".ch-answers button").filter({ has: page.locator("strong").filter({ hasText: q }) })
  await expect(answer(why)).toBeDisabled()
  await answer(ask).click()
  await answer("Ask another").click()
  await expect(answer(ask)).toBeDisabled()
  await expect(answer(why)).toBeEnabled()
  await button(desk, "Undo last choice").click()
  await expect(answer("Ask another")).toBeEnabled()
  await button(desk, "Return to this step · 01 · " + ask).click()
  await expect(answer(why)).toBeDisabled()
  await answer(ask).click()
  await answer("Ask another").click()
  await expect(answer(why)).toBeEnabled()
  await button(desk, "Open this path in Play").click()
  const player = page.locator(".player .manuscript")
  await expect(button(player, why)).toBeVisible()
  await expect(button(player, ask)).toHaveCount(0)
  await button(player, "Board the train").click()
  await expect(player).toContainText("Departure")
  await button(page.locator(".player"), "Conversations").click()
  await expect(answer(why)).toBeEnabled()
  await expect(answer(ask)).toBeDisabled()
})

test("restrict a bulk change to matching replies and add an explicit return to an existing scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { desk, read } = await open(page, sample())
  const search = desk.getByRole("textbox", { name: "Find a topic, speaker or reply" })
  await search.fill("this morning")
  await expect(desk.locator(".ch-item")).toHaveCount(2)
  await desk.getByRole("checkbox", { name: "All responses" }).press("Space")
  await button(desk.locator(".ch-bulk"), "Once").click()
  await expect
    .poll(async () => (await read()).scenes[0].choices.map((c) => !!c.once))
    .toEqual([true, true, false])
  await search.fill("")
  await button(desk, "Leaves").click()
  await expect(desk.locator(".ch-item")).toHaveCount(1)
  await button(desk, "Add a return choice").click()
  const form = modal(page)
  await form.getByLabel("Return wording").fill("Wait for the next train")
  await button(form, "Add a return choice").click()
  await expect(form).toHaveCount(0)
  await expect(desk.locator(".ch-warning")).toContainText("No unconditional way out")
  await button(desk, "Returns").click()
  await expect(desk.locator(".ch-item")).toHaveCount(3)
  await expect.poll(async () => (await read()).scenes[2].choices[0]?.label).toBe("Wait for the next train")
  await page.keyboard.press("Control+z")
  await expect(desk.locator(".ch-warning")).toHaveCount(0)
  await expect(desk.locator(".ch-item")).toHaveCount(2)
})

test("trace a scene deletion conflict to the surviving choice that uses the incoming question", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = sample()
  story.scenes[0].choices[1].target = story.scenes[2].id
  const { desk, read } = await open(page, story)
  await button(desk, "Open reply in script").click()
  await button(page, "Scene options").click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  const form = modal(page)
  await expect(form.getByRole("alert")).toContainText("Other choices depend")
  await expect(button(form, "Delete")).toBeDisabled()
  await button(form, "Waiting room · " + why).click()
  await expect(form).toContainText("Previous choices")
  await button(form, "Cancel").click()
  expect((await read()).scenes).toEqual(story.scenes)
})

test("keep the list and the selected topic in sync across pages, moves and a new draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const story = sample()
  const hub = story.scenes[0]
  hub.choices = Array.from({ length: 50 }, (_, i) => makeChoice(story.scenes[1].id, "Topic " + (i + 1)))
  const { desk } = await open(page, story)
  const current = desk.locator(".ch-item[data-active=true] strong")
  const title = desk.locator(".ch-inspector h2")
  await button(desk, "Topics · 41–50").click()
  await expect(current).toHaveText("Topic 41")
  await expect(title).toHaveText("Topic 41")
  await button(desk, "Move up").click()
  await expect(desk.locator(".ch-list .play-pages")).toContainText("1–40")
  await expect(current).toHaveText("Topic 41")
  await button(desk, "Topics · 41–50").click()
  await desk.locator(".ch-item button").filter({ hasText: "Topic 48" }).click()
  await button(desk, "New topics").click()
  const form = modal(page)
  await form.getByLabel("Question or prompt").fill("A new question")
  await form.getByRole("textbox", { name: /^Reply\*?$/ }).fill("A new reply")
  await button(form, "Create topics").click()
  await expect(form).toHaveCount(0)
  await expect(current).toHaveText("A new question")
  await expect(current).toBeInViewport()
  await expect(title).toHaveText("A new question")
})
